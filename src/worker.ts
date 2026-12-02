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
import { handlePresenceReport, handleRefreshNow, handleSnapshotGet, workerError, type Tier } from './requests.ts'
import { createPresence } from './schedule/presence.ts'
import { createScheduler, type Clock, type Reader, type RefreshOutcome, type Scheduler } from './schedule/scheduler.ts'
import { readSettings, resolveLanguage, type WorkerSettings } from './settings.ts'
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

/** What the worker runs on; tests replace any of it with fakes. */
export type WorkerDeps = {
  clock: Clock
  /** The data reads' Reader; given the current settings for the `orca` path and data folder. */
  reader(settings: () => WorkerSettings): Reader
  /** The demo fixture shown while `demoData` is on (`now` is its `baseTime`). */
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

/** Replaces the worker's dependencies for the next activations; null goes back to the real ones. */
export function setWorkerDeps(next: Partial<WorkerDeps> | null): void {
  deps = next === null ? realDeps : { ...realDeps, ...next }
}

/** Layout edits know the bots and the inferred graph of the latest Snapshot. */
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
  /** Set once the settings were read and reading started. */
  started: Promise<Running | null>
}

type Running = { scheduler: Scheduler; relations: RelationsSource | null; idle(): Promise<void> }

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
  const { clock } = deps
  const { store } = current
  const own = (d: Disposable) => current.disposables.push(d)

  const refuseWhileStopping = (): void => {
    if (current.stopping) throw workerError('unavailable', 'unavailable: worker is shutting down')
  }

  /** The latest Snapshot: nothing read yet, until the settings say what to show. */
  let snapshot: Snapshot = build({}, null, clock.now(), null)

  // --- layout (#11) -----------------------------------------------------------------------------
  const unsubscribe = store.onChange((layout) => {
    orca.panels.post('layout.changed', { rev: layout.rev })
  })
  own({ dispose: unsubscribe })

  own(
    orca.panels.handle('layout.get', async () => {
      refuseWhileStopping()
      return await store.load()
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
      return { layout: res.layout }
    }),
  )

  // --- settings, snapshot, status bar -----------------------------------------------------------
  let settings: WorkerSettings = await readSettings(orca.settings)
  setLanguage(resolveLanguage(settings.language, deps.locale()))
  const relations: RelationsSource | null =
    deps.relationsSource === undefined ? createRelationsStore({ storage: orca.storage, clock }) : deps.relationsSource
  const collector = createRawCollector()
  const presence = createPresence(clock)
  const progress = createRefreshProgress((p) => orca.panels.post('refresh.progress', p))

  const statusBar = createStatusBar(async (view) => {
    if (!orca.host.has('statusBar.update')) return
    await orca.host.call('statusBar.update', { id: 'board', ...view })
  })

  let demo: DemoFixture | null = null
  const demoSnapshot = async (prev: Snapshot | null): Promise<Snapshot> => {
    demo ??= await deps.loadDemo()
    const raw = rawInputFromFixture(demo)
    const evidence = ingest(emptyRelationsState(), evidenceFrom(raw), demo.baseTime)
    return build(raw, infer(evidence, resolveHandles(raw).botIds, demo.baseTime), demo.baseTime, prev)
  }
  const liveSnapshot = (prev: Snapshot | null): Snapshot =>
    build(collector.raw(), relations?.current().relations ?? null, clock.now(), prev)

  snapshot = liveSnapshot(null)
  if (settings.demoData) {
    try {
      snapshot = await demoSnapshot(null)
    } catch {
      orca.log('demo data could not be loaded')
    }
  }

  /** The latest Snapshot: the panel hears of a new rev, and the status bar follows. */
  const publish = (next: Snapshot) => {
    const changed = next.rev !== snapshot.rev
    snapshot = next
    if (changed) orca.panels.post('snapshot.changed', { rev: next.rev })
    void statusBar.show(snapshot)
  }
  void statusBar.show(snapshot)

  // --- reading ----------------------------------------------------------------------------------
  const reader = deps.reader(() => settings)
  const scheduler = createScheduler({
    clock,
    reader,
    planInput: () => planInputOf(snapshot, clock.now(), collector.chatCountChanged()),
  })
  scheduler.setSettings(settings)
  scheduler.setPresence(presence)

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
      .catch(() => undefined) // the next update still runs
  }

  scheduler.onRaw((read) => {
    if (!collector.add(read)) return
    progress.read(read.query)
    if (current.stopping || settings.demoData) return
    publish(liveSnapshot(snapshot))
    const raw = collector.raw()
    if (relations && readOnce(raw)) relate(relations, raw, read.at)
  })

  const tier = (): Tier => {
    if (settings.demoData) return 'off'
    if (presence.state() === 'visible') return 'visible'
    return settings.backgroundSeconds === 0 ? 'off' : 'hidden'
  }

  const refreshNow = (): RefreshOutcome => {
    const outcome = scheduler.refreshNow()
    if (outcome.started) progress.start(snapshot.bots.map((b) => b.id))
    return outcome
  }

  // Settings changes are applied one after another, each from the settings as they are then.
  let applying: Promise<void> = Promise.resolve()
  const applySettings = () =>
    (applying = applying.then(async () => {
      if (current.stopping) return
      const before = settings
      settings = await readSettings(orca.settings, before)
      setLanguage(resolveLanguage(settings.language, deps.locale()))
      scheduler.setSettings(settings)
      if (settings.demoData !== before.demoData) {
        publish(settings.demoData ? await demoSnapshot(snapshot).catch(() => snapshot) : liveSnapshot(snapshot))
      } else {
        void statusBar.show(snapshot) // the language may have changed
      }
    }).catch(() => undefined))
  own(orca.settings.onDidChange(() => void applySettings()))

  for (const event of EVENTS) own(orca.events.on(event, () => scheduler.notifyEvent(event)))

  // --- panel requests and commands --------------------------------------------------------------
  own(
    orca.panels.handle('presence.report', (input) => {
      refuseWhileStopping()
      return handlePresenceReport(input, {
        report: (panelId) => {
          presence.report(panelId)
          scheduler.setPresence(presence)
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
  /** Panel toggles still going: deactivate waits for their reads. */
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
    scheduler,
    relations,
    idle: async () => {
      await applying
      await Promise.all(toggles)
      await relating
      await statusBar.show(snapshot) // waits for the last update; shows nothing new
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
    if (running) {
      await running.scheduler.stop()
      await running.idle()
    }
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
