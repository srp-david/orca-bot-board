// The plugin's worker. Orca calls activate(orca) once when the worker starts.
// It only wires modules together (docs/design.md 4.1).
import type { Disposable, OrcaWorkerApi, PluginEventName } from 'orca/worker'
import { parseLayoutApplyInput } from './board/layout.ts'
import { createLayoutStore, type LayoutStore, type StoreContext } from './board/layout-store.ts'
import { rawInputFromFixture, type DemoFixture } from './model/demo-input.ts'
import { emptyRelationsState, evidenceFrom, infer, ingest } from './model/relations.ts'
import { createRelationsStore } from './model/relations-store.ts'
import { build, resolveHandles, type RawInput, type Relations } from './model/snapshot.ts'
import { createPanelToggle, type PanelToggle } from './open-panel.ts'
import type { Snapshot } from './protocol.ts'
import { createRawCollector, planInputOf } from './raw-input.ts'
import { createOrcaReader } from './reader/orca-reader.ts'
import { createRefreshProgress } from './refresh-progress.ts'
import { handleLayoutGet, handlePresenceReport, handleRefreshNow, handleSnapshotGet, toJson, workerError, type Tier } from './requests.ts'
import { createPresence } from './schedule/presence.ts'
import { createScheduler, type Clock, type Reader, type RefreshOutcome, type Scheduler } from './schedule/scheduler.ts'
import { DEFAULT_SETTINGS, resolveLanguage, watchSettings, type WorkerSettings } from './settings.ts'
import { setLanguage } from './shared/i18n/index.ts'
import { createStatusBar } from './status-bar.ts'

export type LayoutContextProvider = () => StoreContext

/** Where `build` gets its relations from: the `relations.v1` store (#10), or a fake in tests. */
export type RelationsSource = {
  update(raw: RawInput, now: number): Promise<void>
  current(): { relations: Relations | null }
  flush(): Promise<void>
  dispose(): void
}

export type WorkerDeps = {
  clock: Clock
  reader(settings: () => WorkerSettings): Reader
  loadDemo(): Promise<DemoFixture>
  /** The locale `language: auto` follows: the worker cannot read Orca's display language. */
  locale(): string
  /** Left out, each activation makes its own store; null is no relations. */
  relationsSource?: RelationsSource | null
}

const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

const realDeps: WorkerDeps = {
  clock: realClock,
  reader: (settings) => createOrcaReader({ settings: () => settings() }),
  // A JSON import: no Node module needed, and loaded only once demo data is turned on.
  loadDemo: async () =>
    ((await import('../demo/fixtures/hub.json', { with: { type: 'json' } })) as { default: DemoFixture }).default,
  locale: () => Intl.DateTimeFormat().resolvedOptions().locale,
}

let deps: WorkerDeps = realDeps

export function setWorkerDeps(next: Partial<WorkerDeps> | null): void {
  deps = next === null ? realDeps : { ...realDeps, ...next }
}

const snapshotLayoutContext = (snapshot: Snapshot): StoreContext => {
  const { edges } = snapshot.graph
  const ids = snapshot.bots.map((b) => b.id)
  const parent: Record<string, string | null> = Object.fromEntries(ids.map((id) => [id, null]))
  for (const e of edges) if (e.primary) parent[e.to] = e.from
  return { knownBotIds: ids, graph: { bots: ids, parent, edges } }
}

/** What one activation owns; deactivate closes it. */
type Session = {
  store: LayoutStore
  disposables: Disposable[]
  stopping: boolean
  started: Promise<Running | null>
}

type Running = {
  relations: RelationsSource | null
  /** Stops reading and waits for everything going on. */
  stop(): Promise<void>
}

let layoutContextProvider: LayoutContextProvider | null = null
let session: Session | null = null

/** Replaces the bot-list/inferred-graph provider for layout edits (tests). It lasts until the
 *  next deactivate; without one, layout edits follow the latest Snapshot. */
export function setLayoutContextProvider(provider: LayoutContextProvider | null): void {
  layoutContextProvider = provider
}

const EVENTS: PluginEventName[] = ['agent.status.changed', 'workspace.created', 'workspace.removed']

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  // The layout store keeps its own timers (#11); close() clears them.
  const store = createLayoutStore({ storage: orca.storage })
  const ready = Promise.withResolvers<Running | null>()
  const current: Session = { store, disposables: [], stopping: false, started: ready.promise }
  session = current
  try {
    await start(orca, current, ready)
  } catch (error) {
    ready.resolve(null)
    throw error
  }
}

async function start(orca: OrcaWorkerApi, current: Session, ready: PromiseWithResolvers<Running | null>): Promise<void> {
  const { clock, reader: makeReader, loadDemo, locale, relationsSource } = deps
  const { store } = current
  const own = (d: Disposable) => current.disposables.push(d)
  const post = (event: string, payload: object) => orca.panels.post(event, toJson(payload))

  const refuseWhileStopping = (): void => {
    if (current.stopping) throw workerError('unavailable', 'unavailable: worker is shutting down')
  }

  let snapshot: Snapshot = build({}, null, clock.now(), null)

  const unsubscribe = store.onChange((layout) => {
    post('layout.changed', { rev: layout.rev })
  })
  own({ dispose: unsubscribe })

  own(
    orca.panels.handle('layout.get', async (input) => {
      refuseWhileStopping()
      return await handleLayoutGet(input, { load: () => store.load() })
    }),
  )

  own(
    orca.panels.handle('layout.apply', async (input) => {
      refuseWhileStopping()
      const parsed = parseLayoutApplyInput(input)
      if (!parsed.ok) {
        throw workerError('invalid_params', `invalid_params: ${parsed.detail}`)
      }
      const context = layoutContextProvider?.() ?? snapshotLayoutContext(snapshot)
      const res = await store.apply(parsed.value.baseRev, parsed.value.op, context)
      if (!res.ok) {
        if (res.reason === 'conflict') {
          throw workerError('conflict', 'conflict: layout revision mismatch')
        }
        throw workerError('invalid_params', `${res.reason}: layout edit rejected`)
      }
      return toJson({ layout: res.layout })
    }),
  )

  // Watched before the first read, so no change is missed while it is on its way.
  const watch = watchSettings(orca.settings, clock, (message) => orca.log(message))
  own(watch)
  const firstSettings = await watch.first()
  let settings: WorkerSettings = firstSettings ?? DEFAULT_SETTINGS
  setLanguage(resolveLanguage(settings.language, locale()))
  const relations: RelationsSource | null =
    relationsSource === undefined ? createRelationsStore({ storage: orca.storage, clock }) : relationsSource
  const collector = createRawCollector()
  const presence = createPresence(clock)
  const progress = createRefreshProgress((p) => post('refresh.progress', p))

  const statusBar = createStatusBar(async (view) => {
    if (!orca.host.has('statusBar.update')) return
    await orca.host.call('statusBar.update', { id: 'board', ...view })
  })

  let demo: DemoFixture | null = null
  const demoSnapshot = async (prev: () => Snapshot | null): Promise<Snapshot | null> => {
    try {
      const fixture = demo ?? (await loadDemo())
      const raw = rawInputFromFixture(fixture)
      const evidence = ingest(emptyRelationsState(), evidenceFrom(raw), fixture.baseTime)
      const next = build(raw, infer(evidence, resolveHandles(raw).botIds, fixture.baseTime), fixture.baseTime, prev())
      demo = fixture
      return next
    } catch {
      orca.log('demo data could not be loaded')
      return null
    }
  }
  const liveSnapshot = (prev: Snapshot | null): Snapshot =>
    build(collector.raw(), relations?.current().relations ?? null, clock.now(), prev)

  if (settings.demoData) snapshot = (await demoSnapshot(() => null)) ?? snapshot

  const publish = (next: Snapshot) => {
    const changed = next.rev !== snapshot.rev
    snapshot = next
    if (changed) post('snapshot.changed', { rev: next.rev })
    void statusBar.show(snapshot)
  }
  void statusBar.show(snapshot)

  let showingDemo: Promise<void> | null = null
  const showDemo = () => {
    showingDemo ??= demoSnapshot(() => snapshot)
      .then((next) => {
        if (next !== null && !current.stopping && settings.demoData) publish(next)
      })
      .finally(() => (showingDemo = null))
  }

  const reader = makeReader(() => settings)
  /** Null until the settings were read once: they may say to read nothing. */
  let scheduler: Scheduler | null = null

  /**
   * Every known bot's chats were tried once, well or not. Mail counts once by sequence, so an update
   * before that would use up mail whose chats it cannot yet tell a bot by.
   */
  const readOnce = (raw: RawInput) =>
    raw.bots?.data != null && raw.bots.data.bots.every((bot) => Object.hasOwn(raw.chats ?? {}, bot.id))

  /** Relation updates run one after another; each one's result is shown when it is done. */
  let relating: Promise<void> = Promise.resolve()
  const relate = (source: RelationsSource, raw: RawInput, now: number) => {
    relating = relating
      .then(() => source.update(raw, now))
      .catch(() => orca.log('relations could not be read or saved; a later update tries again'))
      .then(() => {
        if (!current.stopping && !settings.demoData) publish(liveSnapshot(snapshot))
      })
      .catch(() => orca.log('the Snapshot could not be shown after a relation update'))
  }

  const startReading = () => {
    scheduler = createScheduler({
      clock,
      reader,
      planInput: () => planInputOf(snapshot, clock.now(), collector.chatCountChanged()),
    })
    scheduler.setSettings(settings)
    scheduler.setPresence(presence)
    scheduler.onRaw((read) => {
      progress.read(read.query)
      if (!collector.add(read)) return
      if (current.stopping || settings.demoData) return
      publish(liveSnapshot(snapshot))
      const raw = collector.raw()
      if (relations && readOnce(raw)) relate(relations, raw, read.at)
    })
  }

  const tier = (): Tier => {
    if (scheduler === null || settings.demoData) return 'off'
    if (presence.state() === 'visible') return 'visible'
    return settings.backgroundSeconds === 0 ? 'off' : 'hidden'
  }

  const refreshNow = (): RefreshOutcome => {
    if (settings.demoData && demo === null) showDemo()
    const outcome: RefreshOutcome = scheduler?.refreshNow() ?? { started: false }
    if (outcome.started) progress.start(snapshot.bots.map((b) => b.id))
    return outcome
  }

  const applySettings = (next: WorkerSettings) => {
    if (current.stopping) return
    const before = settings
    settings = next
    setLanguage(resolveLanguage(settings.language, locale()))
    if (scheduler === null) startReading()
    else scheduler.setSettings(settings)
    if (settings.demoData === before.demoData) void statusBar.show(snapshot) // the language may have changed
    else publish(settings.demoData ? build({}, null, clock.now(), snapshot) : liveSnapshot(snapshot))
    if (settings.demoData && (!before.demoData || demo === null)) showDemo()
  }
  if (firstSettings !== null && !current.stopping) startReading()
  watch.follow(applySettings)

  for (const event of EVENTS) own(orca.events.on(event, () => scheduler?.notifyEvent(event)))

  own(
    orca.panels.handle('presence.report', (input) => {
      refuseWhileStopping()
      return handlePresenceReport(input, {
        report: (panelId) => {
          presence.report(panelId)
          scheduler?.setPresence(presence)
        },
        tier,
      })
    }),
  )
  own(
    orca.panels.handle('snapshot.get', (input) => {
      refuseWhileStopping()
      return handleSnapshotGet(input, { current: () => snapshot })
    }),
  )
  own(
    orca.panels.handle('refresh.now', (input) => {
      refuseWhileStopping()
      return handleRefreshNow(input, { refreshNow })
    }),
  )

  const panel: PanelToggle = createPanelToggle({
    visible: () => presence.state() === 'visible',
    reader,
    closeSidebar: async () => {
      await orca.host.call('commands.run', { action: 'sidebar.right.toggle' })
    },
  })
  const toggles = new Set<Promise<unknown>>()
  own(
    orca.commands.register('togglePanel', async () => {
      if (current.stopping) return
      const run = panel.toggle().catch(() => 'failed' as const)
      toggles.add(run)
      const outcome = await run
      toggles.delete(run)
      if (outcome === 'failed') orca.log('togglePanel: the panel could not be opened')
    }),
  )
  own(
    orca.commands.register('refresh', () => {
      if (!current.stopping) refreshNow()
    }),
  )

  ready.resolve({
    relations,
    stop: async () => {
      watch.dispose()
      await scheduler?.stop()
      await watch.idle()
      await Promise.all(toggles)
      await showingDemo
      await relating
      await statusBar.show(snapshot)
    },
  })
}

/**
 * Stops reading (a read or a relation update going on finishes first) and every timer, saves the
 * layout and relations, then releases handlers. A failed final save rejects, after everything else
 * was done.
 */
export async function deactivate(): Promise<void> {
  const current = session
  session = null
  layoutContextProvider = null
  if (!current) return

  current.stopping = true
  const errors: unknown[] = []
  try {
    const running = await current.started
    await running?.stop()
    try {
      await current.store.close()
    } catch (error) {
      errors.push(error)
    }
    try {
      await running?.relations?.flush()
    } catch (error) {
      errors.push(error)
    }
    running?.relations?.dispose()
  } finally {
    for (const d of current.disposables) d.dispose()
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'deactivate could not save everything')
}
