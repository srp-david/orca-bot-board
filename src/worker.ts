// The plugin's worker. Orca calls activate(orca) once when the worker starts.
// It only wires modules together (docs/design.md 4.1).
import { randomUUID } from 'node:crypto'
import type { Disposable, OrcaWorkerApi, PluginEventName } from 'orca/worker'
import { createAvatarsStore, type AvatarsStore } from './avatars.ts'
import { parseLayoutApplyInput } from './board/layout.ts'
import { createLayoutStore, type LayoutAnswer, type LayoutStore, type StoreContext } from './board/layout-store.ts'
import { rawInputFromFixture, type DemoFixture } from './model/demo-input.ts'
import { parseBotItemShow, type RawBotItemShow } from './model/guards.ts'
import { itemHistoryOf } from './model/history.ts'
import { emptyRelationsState, evidenceFrom, infer, ingest } from './model/relations.ts'
import { createRelationsStore } from './model/relations-store.ts'
import { build, resolveHandles, type RawInput, type Relations } from './model/snapshot.ts'
import { createNavigator } from './navigate.ts'
import { createNotifier } from './notify.ts'
import { createPanelToggle, type PanelToggle } from './open-panel.ts'
import type { ItemHistoryAnswer, Snapshot } from './protocol.ts'
import { createRawCollector, createRelationMail, planInputOf } from './raw-input.ts'
import { createOrcaReader } from './reader/orca-reader.ts'
import { createRefreshProgress } from './refresh-progress.ts'
import { handleAvatarGet, handleItemHistory, handleLayoutGet, handleNavigate, handlePresenceReport, handleRefreshNow, handleSnapshotGet, toJson, workerError, type Tier } from './requests.ts'
import { createPresence } from './schedule/presence.ts'
import { createScheduler, type Clock, type Reader, type RefreshOutcome, type Scheduler } from './schedule/scheduler.ts'
import { DEFAULT_SETTINGS, resolveLanguage, watchSettings, type WorkerSettings } from './settings.ts'
import { inferredGraphOf } from './shared/auto-layout.ts'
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
  platform: NodeJS.Platform
  /** Left out, each activation makes its own store; null is no relations. */
  relationsSource?: RelationsSource | null
  avatars?: (input: { platform: NodeJS.Platform }) => AvatarsStore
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
  platform: process.platform,
}

let deps: WorkerDeps = realDeps

export function setWorkerDeps(next: Partial<WorkerDeps> | null): void {
  deps = next === null ? realDeps : { ...realDeps, ...next }
}

const snapshotLayoutContext = (snapshot: Snapshot): StoreContext => {
  const graph = inferredGraphOf(snapshot)
  return { knownBotIds: graph.bots, graph }
}

/** What one activation owns; deactivate closes it. */
type Session = {
  store: LayoutStore
  disposables: Disposable[]
  stopping: boolean
  started: Promise<Running | null>
}

type WorkerPost = 'layout.changed' | 'refresh.progress' | 'snapshot.changed'

type Running = {
  relations: RelationsSource | null
  stop(): Promise<void>
}

let layoutContextProvider: LayoutContextProvider | null = null
let session: Session | null = null

/** Replaces the bot-list/inferred-graph provider for layout edits (tests). It lasts until the
 *  next deactivate; without one, layout edits follow the latest Snapshot. */
export function setLayoutContextProvider(provider: LayoutContextProvider | null): void {
  layoutContextProvider = provider
}

const EVENTS = ['agent.status.changed', 'workspace.created', 'workspace.removed'] as const satisfies readonly PluginEventName[]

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
  const { clock, reader: makeReader, loadDemo, locale, platform, relationsSource, avatars: makeAvatars = createAvatarsStore } = deps
  const { store } = current
  const own = (d: Disposable) => current.disposables.push(d)
  const workerId = randomUUID()
  const post = (event: WorkerPost, payload: Record<string, number | string>) => orca.panels.post(event, toJson(payload))

  const refuseWhileStopping = (): void => {
    if (current.stopping) throw workerError('unavailable', 'unavailable: worker is shutting down')
  }

  let snapshot: Snapshot = build({}, null, clock.now(), null)

  const unsubscribe = store.onChange((layout) => {
    post('layout.changed', { rev: layout.rev })
  })
  own({ dispose: unsubscribe })
  const unsubscribeSaves = store.onSaveState(({ rev, failed, seq }) => {
    if (current.stopping) return
    post('layout.changed', { rev, saveFailed: failed ? 1 : 0, saveSeq: seq, saveWorker: workerId })
  })
  own({ dispose: unsubscribeSaves })

  own(
    orca.panels.handle('layout.get', async (input) => {
      refuseWhileStopping()
      const layout = await handleLayoutGet(input, { load: () => store.load() })
      // A worker that stops tells no panel how its last write went, so it must not answer as if all went well.
      refuseWhileStopping()
      const last = store.lastSave() ?? { seq: 0, rev: layout.rev, failed: false }
      return toJson<LayoutAnswer>({ ...layout, saveState: { worker: workerId, ...last } })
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

  const watch = watchSettings(orca.settings, clock, (message) => orca.log(message))
  own(watch)
  const firstSettings = await watch.first()
  let settings: WorkerSettings = firstSettings ?? DEFAULT_SETTINGS
  setLanguage(resolveLanguage(settings.language, locale()))
  const relations: RelationsSource | null =
    relationsSource === undefined ? createRelationsStore({ storage: orca.storage, clock }) : relationsSource
  const collector = createRawCollector()
  const mail = createRelationMail(collector)
  const live = () => !current.stopping && !settings.demoData
  const avatars = makeAvatars({ platform })
  const navigator = createNavigator({ host: orca.host, platform, raw: () => collector.raw(), live })
  const presence = createPresence(clock)
  const progress = createRefreshProgress((p) => post('refresh.progress', p))

  const statusBar = createStatusBar(async (view) => {
    if (!orca.host.has('statusBar.update')) return
    await orca.host.call('statusBar.update', { id: 'board', ...view })
  })
  const notifier = createNotifier({
    host: orca.host,
    storage: orca.storage,
    clock,
    log: (message) => orca.log(message),
    stopping: () => current.stopping,
  })

  let demo: DemoFixture | null = null
  const buildOptions = () => ({ staleNeedsYouMinutes: settings.staleNeedsYouMinutes, correlateItems: settings.correlateItems })
  const demoSnapshot = (fixture: DemoFixture, prev: Snapshot | null): Snapshot => {
    const raw = rawInputFromFixture(fixture)
    const evidence = ingest(emptyRelationsState(), evidenceFrom(raw), fixture.baseTime)
    const relations = infer(evidence, resolveHandles(raw).botIds, fixture.baseTime)
    return build(raw, relations, fixture.baseTime, prev, undefined, undefined, buildOptions())
  }
  /** Nothing is waited for between building and showing: the settings may change in a wait. */
  const loadDemoThen = async (prev: () => Snapshot | null, show: (next: Snapshot) => void): Promise<void> => {
    let next: Snapshot
    try {
      const fixture = demo ?? (await loadDemo())
      next = demoSnapshot(fixture, prev())
      demo = fixture
    } catch {
      orca.log('demo data could not be loaded')
      return
    }
    show(next)
  }
  const liveSnapshot = (prev: Snapshot | null): Snapshot =>
    build(collector.raw(), relations?.current().relations ?? null, clock.now(), prev, navigator.homeBotIds(), avatars.current(), buildOptions())

  if (settings.demoData) await loadDemoThen(() => null, (next) => (snapshot = next))

  const publish = (next: Snapshot) => {
    const changed = next.rev !== snapshot.rev
    snapshot = next
    if (changed) post('snapshot.changed', { rev: next.rev })
    void statusBar.show(snapshot)
    void notifier.check(snapshot, settings)
  }
  void statusBar.show(snapshot)

  let showingDemo: Promise<void> | null = null
  const showDemo = () => {
    showingDemo ??= loadDemoThen(
      () => snapshot,
      (next) => {
        if (!current.stopping && settings.demoData) publish(next)
      },
    ).finally(() => (showingDemo = null))
  }

  const reader = makeReader(() => settings)
  /** Null until the settings were read once: they may say to read nothing. */
  let scheduler: Scheduler | null = null

  /** Relation updates run one after another; each one's result is shown when it is done. */
  let relating: Promise<void> = Promise.resolve()
  const relate = (source: RelationsSource, input: RawInput, now: number) => {
    relating = relating
      .then(() => source.update(input, now))
      .then(() => mail.counted(input))
      .catch(() => orca.log('relations could not be read or saved; a later update tries again'))
      .then(() => {
        if (!current.stopping && !settings.demoData) publish(liveSnapshot(snapshot))
      })
      .catch(() => orca.log('the Snapshot could not be shown after a relation update'))
  }

  /** Moves and workspace lists going on: deactivate waits for them. */
  const navigating = new Set<Promise<unknown>>()
  async function thenShowHomes<T>(asking: Promise<T>): Promise<T> {
    navigating.add(asking)
    const answer = await asking
    navigating.delete(asking)
    try {
      if (live()) publish(liveSnapshot(snapshot))
    } catch {
      orca.log('the Snapshot could not be shown after a workspace list')
    }
    return answer
  }
  const listHomes = () => {
    if (scheduler === null || !live()) return
    void thenShowHomes(navigator.listWorkspaces())
  }

  const mayReadDisk = () => scheduler !== null && live()

  let syncing: Promise<void> = Promise.resolve()
  const syncAvatars = () => {
    syncing = syncing
      .then(async () => {
        if (!mayReadDisk()) return
        await avatars.sync(collector.raw())
        if (live()) publish(liveSnapshot(snapshot))
      })
      .catch(() => orca.log('avatars could not be read; a later list tries again'))
  }

  const picturesOnTheirWay = new Set<Promise<unknown>>()
  const picturesOf = async (keys: readonly string[]): Promise<Record<string, string | null>> => {
    if (mayReadDisk()) {
      const asking = avatars.get(keys)
      picturesOnTheirWay.add(asking)
      const pictures = await asking.finally(() => picturesOnTheirWay.delete(asking))
      if (live()) return pictures
    }
    return Object.fromEntries(keys.map((key) => [key, null]))
  }

  const demoShow = async (number: number): Promise<RawBotItemShow | null> => {
    const fixture = demo ?? (await loadDemo().catch(() => null))
    if (fixture === null || !settings.demoData) throw workerError('unavailable', 'unavailable: demo data could not be read')
    const parsed = parseBotItemShow(fixture.responses[`bot item show ${number} --json`])
    return parsed.ok ? parsed.value : null
  }
  const liveShow = async (number: number): Promise<RawBotItemShow> => {
    const result = (await scheduler?.readNow({ kind: 'bot.item.show', item: String(number) })) ?? null
    const parsed = result?.ok ? parseBotItemShow(result.data) : null
    if (!parsed?.ok || settings.demoData) throw workerError('unavailable', 'unavailable: the item could not be read now')
    return parsed.value
  }
  const historyOf = async (botId: string, number: number): Promise<ItemHistoryAnswer> => {
    const ofDemo = settings.demoData
    const show = await (ofDemo ? demoShow(number) : liveShow(number))
    if (show?.item.owner?.botId !== botId) {
      if (ofDemo) return { events: [], more: false }
      throw workerError('invalid_params', 'invalid_params: the item is not of this bot')
    }
    return itemHistoryOf(show, new Map(snapshot.bots.map((b) => [b.id, b.name])))
  }
  const historiesOnTheirWay = new Set<Promise<unknown>>()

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
      mail.add(read)
      const bots = collector.raw().bots
      if (read.query.kind === 'bot.list' && bots?.data && bots.error === null) progress.listed(bots.data.bots.map((b) => b.id))
      if (current.stopping || settings.demoData) return
      publish(liveSnapshot(snapshot))
      const homesMayMove =
        (read.query.kind === 'bot.list' && bots?.error === null) ||
        (read.query.kind === 'worktree.ps' && collector.raw().worktrees?.error === null)
      if (homesMayMove) {
        listHomes()
        syncAvatars()
      }
      const input = relations && mail.input()
      if (relations && input) relate(relations, input, read.at)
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

  const rebuilt = (): Snapshot => {
    if (!settings.demoData) return liveSnapshot(snapshot)
    return demo === null ? snapshot : demoSnapshot(demo, snapshot)
  }

  const applySettings = (next: WorkerSettings) => {
    if (current.stopping) return
    const before = settings
    settings = next
    setLanguage(resolveLanguage(settings.language, locale()))
    if (scheduler === null) startReading()
    else scheduler.setSettings(settings)
    if (settings.demoData !== before.demoData) publish(settings.demoData ? build({}, null, clock.now(), snapshot) : liveSnapshot(snapshot))
    else if (settings.staleNeedsYouMinutes !== before.staleNeedsYouMinutes || settings.correlateItems !== before.correlateItems) publish(rebuilt())
    else {
      void statusBar.show(snapshot) // the language may have changed
      void notifier.check(snapshot, settings) // it may have been turned on
    }
    if (settings.demoData && (!before.demoData || demo === null)) showDemo()
    if (!settings.demoData && before.demoData) {
      listHomes()
      syncAvatars()
    }
  }
  if (firstSettings !== null && !current.stopping) startReading()
  watch.follow(applySettings)

  for (const event of EVENTS) {
    own(
      orca.events.on(event, () => {
        scheduler?.notifyEvent(event)
        if (event !== 'agent.status.changed') listHomes()
      }),
    )
  }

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
  own(
    orca.panels.handle('navigate', async (input) => {
      refuseWhileStopping()
      return await handleNavigate(input, { go: (target) => thenShowHomes(navigator.go(target)) })
    }),
  )
  own(
    orca.panels.handle('avatar.get', async (input) => {
      refuseWhileStopping()
      return await handleAvatarGet(input, { get: picturesOf })
    }),
  )
  own(
    orca.panels.handle('item.history', async (input) => {
      refuseWhileStopping()
      const answering = handleItemHistory(input, { history: historyOf })
      historiesOnTheirWay.add(answering)
      return await answering.finally(() => historiesOnTheirWay.delete(answering))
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
      await Promise.all(navigating)
      await showingDemo
      await relating
      await syncing
      await Promise.allSettled(picturesOnTheirWay)
      await Promise.allSettled(historiesOnTheirWay)
      await statusBar.show(snapshot)
      await notifier.idle()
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
