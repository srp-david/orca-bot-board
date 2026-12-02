// Panel entry: joins the frame API, the state and the views (docs/design.md 8.5, 9, 11).
import type { OrcaFrameApi } from 'orca/frame'
import type { Disposable } from 'orca/host'
import type { LayoutAnswer } from '../board/layout-store.ts'
import type { Layout, LayoutOp } from '../board/layout.ts'
import type { ItemHistoryAnswer, NavigateAnswer, NavigateTarget, Snapshot } from '../protocol.ts'
import type { RefreshOutcome } from '../schedule/scheduler.ts'
import { setLanguage } from '../shared/i18n/index.ts'
import { createPanelAvatarCache } from './avatars.ts'
import { createBoardEdit } from './board-edit.ts'
import {
  createUiStorage, initialState, parseSettings, reduce, screenLanguage, type PanelEvent,
  type PanelSettings, type PanelState,
} from './store.ts'
import { editContextOf } from './views/board-model.ts'
import { createDecisions } from './views/decisions.ts'
import { createHeader } from './views/header.ts'
import { createScoreboard } from './views/scoreboard.ts'
import { createTabPanels } from './views/tab-panels.ts'

export type PanelEnv = {
  orca: Pick<OrcaFrameApi, 'locale' | 'plugin' | 'storage' | 'settings'>
  document: Document
  /** This document's id in `presence.report`: 1 to 64 of [A-Za-z0-9_-]. */
  panelId: string
  now(): number
  setTimeout(cb: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  requestAnimationFrame(cb: () => void): void
}

export type Panel = {
  state(): PanelState
  dispatch(event: PanelEvent): void
  dispose(): void
}

const REPORT_MS = 15_000
const TICK_MS = 1_000
const RETRY_FIRST_MS = 5_000
const RETRY_MAX_MS = 30_000

export function bootPanel(env: PanelEnv): Panel {
  const { orca, document } = env
  let disposed = false
  let state = initialState()

  const uiStorage = createUiStorage(orca.storage, (ui) => dispatch({ type: 'ui.restored', ui }))
  const scoreboard = createScoreboard(document, (target) => dispatch({ type: 'score.picked', target }))
  const header = createHeader(document, {
    selectTab: (tab) => dispatch({ type: 'tab.selected', tab }),
    refresh: () => void worker.refresh(),
  })
  const avatars = createPanelAvatarCache({
    // Also called for what an answer left out, when another tab may be shown: those keys wait for the decisions.
    fetchAvatars: async (keys) => {
      if (disposed || state.ui.tab !== 'decisions') return { avatars: {} }
      return (await orca.plugin.request('avatar.get', { keys: [...keys] })) as unknown as { avatars: Record<string, string | null> }
    },
  })
  const decisions = createDecisions(document, {
    now: () => env.now(),
    requestHistory: (botId, number) => worker.itemHistory(botId, number),
    navigate: (target) => worker.navigate(target),
    avatars,
  })
  const tabPanels = createTabPanels(document, {
    clearFilter: () => dispatch({ type: 'filter.cleared' }),
    selectView: (view) => dispatch({ type: 'boardView.selected', view }),
    toggleSecondaryEdges: () => dispatch({ type: 'secondaryEdges.toggled' }),
    selectBot: (botId) => dispatch({ type: 'bot.selected', botId }),
    navigate: (target) => void worker.navigate(target).catch(() => undefined),
    editing: {
      toggle: () => dispatch({ type: 'editing.toggled' }),
      edit: (op) => worker.edit(op),
      undo: () => worker.undo(),
      openSheet: (sheet) => dispatch({ type: 'sheet.opened', sheet }),
      closeSheet: () => dispatch({ type: 'sheet.closed' }),
    },
  }, decisions)
  document.body.append(scoreboard.el, header.el, ...tabPanels.els)

  function render() {
    scoreboard.update(state)
    header.update(state, env.now())
    tabPanels.update(state, env.now())
  }

  function dispatch(event: PanelEvent) {
    if (disposed) return
    const before = state
    state = reduce(state, event)
    const asStored = event.type === 'ui.restored' && state.ui === event.ui
    const chosen = state.ui !== before.ui || state.dirtyUiFields !== before.dirtyUiFields
    if (chosen && !asStored) keepUi()
    if (event.type === 'snapshot.received' || state.ui.tab !== before.ui.tab) void loadAvatars()
    render()
  }

  async function loadAvatars() {
    if (state.ui.tab !== 'decisions' || state.snapshot === null) return
    const { bots, items } = state.snapshot
    const asking = new Set(items.filter((i) => i.status === 'needs_you').map((i) => i.botId))
    avatars.prune(new Set(bots.flatMap((b) => b.avatarKey ?? [])))
    const changed = await avatars.ensure(bots.filter((b) => asking.has(b.id)).flatMap((b) => b.avatarKey ?? []))
    if (changed && !disposed) render()
  }

  function keepUi() {
    if (uiStorage.isRead()) void uiStorage.save(state.ui)
    else void uiStorage.load()
  }

  function applySettings(settings: PanelSettings) {
    const language = screenLanguage(settings.language, orca.locale)
    setLanguage(language)
    document.documentElement.setAttribute('lang', language)
    document.documentElement.setAttribute('data-animations', settings.animations)
    dispatch({ type: 'settings.changed', settings })
  }

  const settings = followSettings(orca.settings, applySettings, () => worker.retryLater())
  const worker = linkWorker(env, { state: () => state, dispatch, ensureSettings: settings.ensureApplied })

  applySettings(state.settings)
  void uiStorage.load()
  void worker.connect()
  const ticking = tickWhileDrawn(env, () => {
    worker.reportWhenDue()
    render()
  })

  document.defaultView?.addEventListener('resize', render)

  return {
    state: () => state,
    dispatch,
    dispose() {
      disposed = true
      document.defaultView?.removeEventListener('resize', render)
      for (const part of [settings, worker, ticking]) part.dispose()
    },
  }
}

type SettingsFollower = Disposable & {
  ensureApplied(): Promise<void>
}

function followSettings(
  api: PanelEnv['orca']['settings'],
  apply: (settings: PanelSettings) => void,
  failed: () => void,
): SettingsFollower {
  let disposed = false
  let applied = false
  let turn = 0

  async function read() {
    applied = false
    const mine = ++turn
    const settings = parseSettings(await api.get())
    if (disposed || mine !== turn) return
    applied = true
    apply(settings)
  }

  const subscription = api.onDidChange(() => void read().catch(failed))
  return {
    ensureApplied: async () => {
      if (!applied) await read()
    },
    dispose() {
      disposed = true
      subscription.dispose()
    },
  }
}

function tickWhileDrawn(env: PanelEnv, onTick: () => void): Disposable {
  let disposed = false
  let timer: unknown = null

  // Orca does not say whether a panel is shown; a hidden one gets no animation frames (design 8.5).
  // So the next tick is set from a frame only, and everything stops with the frames.
  function onFrame() {
    if (disposed) return
    onTick()
    timer = env.setTimeout(() => env.requestAnimationFrame(onFrame), TICK_MS)
  }

  env.requestAnimationFrame(onFrame)
  return {
    dispose() {
      disposed = true
      if (timer !== null) env.clearTimeout(timer)
    },
  }
}

type WorkerLink = Disposable & {
  connect(): Promise<void>
  retryLater(): void
  refresh(): Promise<void>
  edit(op: LayoutOp): boolean
  undo(): void
  reportWhenDue(): void
  itemHistory(botId: string, number: number): Promise<ItemHistoryAnswer>
  navigate(target: NavigateTarget): Promise<NavigateAnswer>
}

/** How a write of the layout went. Null: the worker, or the place among its writes, was not told. */
type Write = { worker: string | null; rev: number; failed: boolean; seq: number | null }

const NOT_TOLD = { worker: null, rev: -1, failed: false, seq: -1 }

type LinkDeps = { state(): PanelState; dispatch(event: PanelEvent): void; ensureSettings(): Promise<void> }

function linkWorker(env: PanelEnv, { state, dispatch, ensureSettings }: LinkDeps): WorkerLink {
  const { plugin } = env.orca
  const disposables: Disposable[] = []
  let disposed = false

  /** A worker that started again counts revs from 1: a rev from before it says nothing. */
  let haveRev: number | null = null

  let refused = false
  /** The newest write that the worker of the layout told of. An edit is taken before it is written (design 11). */
  let lastWrite: Write & { seq: number } = NOT_TOLD
  let toldSinceAsked: Write[] = []

  const pullSnapshot = coalesced(async () => {
    const snapshot = snapshotIn(await plugin.request('snapshot.get', haveRev === null ? {} : { haveRev }))
    if (snapshot === null) return
    haveRev = snapshot.rev
    dispatch({ type: 'snapshot.received', snapshot, at: env.now() })
  })

  const edits = createBoardEdit({
    get: readLayout,
    apply: async (baseRev, op) => layoutIn(await plugin.request('layout.apply', { baseRev, op })),
    context() {
      const { snapshot } = state()
      return snapshot === null ? null : editContextOf(snapshot, env.now())
    },
    changed(layout, undoable) {
      if (undoable !== state().undoable) dispatch({ type: 'undo.changed', undoable })
      dispatch({ type: 'layout.received', layout })
    },
    saved() {
      refused = false
      tellSaveFailed()
    },
    failed(error) {
      refused = true
      tellSaveFailed()
      if (isUnreachable(error)) lost()
    },
    readFailed: layoutUnread,
  })
  const pullLayout = coalesced(edits.pull)

  function tellSaveFailed() {
    const failed = refused || lastWrite.failed
    if (failed !== state().saveFailed) dispatch({ type: 'save.changed', failed })
  }

  function isOfOtherWorker({ worker }: Write): boolean {
    return worker !== null && lastWrite.worker !== null && worker !== lastWrite.worker
  }

  function keepNewest(write: Write) {
    if (isOfOtherWorker(write)) return
    const { worker, rev, failed, seq } = write
    if (seq === null ? rev < lastWrite.rev : seq <= lastWrite.seq) return
    lastWrite = { worker: worker ?? lastWrite.worker, rev, failed, seq: seq ?? lastWrite.seq }
  }

  function heardOfWrite(write: Write) {
    toldSinceAsked.push(write)
    const other = isOfOtherWorker(write)
    keepNewest(write)
    tellSaveFailed()
    // Another worker is one that is gone, or one that started again: what is read tells which.
    if (other || write.rev > (state().layout?.rev ?? write.rev)) void pullOrReconnect(pullLayout, layoutUnread)
  }

  /** What is answered is of the worker of now, unless one that the panel did not know yet told of a write meanwhile. */
  async function readLayout(): Promise<Layout> {
    for (;;) {
      const known = lastWrite.worker
      const told: Write[] = (toldSinceAsked = [])
      const { saveState, ...layout } = (await plugin.request('layout.get')) as unknown as LayoutAnswer
      if (saveState === undefined) {
        if (told.length === 0) forgetFailure(layout.rev)
      } else {
        if (told.some(({ worker }) => worker !== null && worker !== known && worker !== saveState.worker)) continue
        if (saveState.worker !== lastWrite.worker || saveState.seq >= lastWrite.seq) lastWrite = saveState
      }
      told.forEach(keepNewest)
      tellSaveFailed()
      return layout
    }
  }

  /** A worker that does not answer how its last write went tells again of a failed one before it answers. */
  function forgetFailure(readRev: number) {
    if (readRev < lastWrite.rev) lastWrite = { ...lastWrite, rev: readRev, failed: false }
    else if (connecting) lastWrite = { ...lastWrite, failed: false }
  }

  function layoutUnread(error: unknown) {
    if (isUnreachable(error)) lost()
    else retryLater()
  }

  let connecting = false
  let retryAfterConnecting = false
  let retry: unknown = null
  let retryMs = RETRY_FIRST_MS

  function retryLater() {
    if (connecting) retryAfterConnecting = true
    if (disposed || connecting || retry !== null) return
    retry = env.setTimeout(() => void connect(), retryMs)
    retryMs = Math.min(RETRY_MAX_MS, retryMs * 2)
  }

  async function connect() {
    if (connecting) return
    if (retry !== null) env.clearTimeout(retry)
    retry = null
    connecting = true
    retryAfterConnecting = false
    haveRev = null
    const [snapshot, layout, settings] = await Promise.allSettled([pullSnapshot(), pullLayout(), ensureSettings()])
    connecting = false
    const lost = snapshot.status === 'rejected' || (layout.status === 'rejected' && isUnreachable(layout.reason))
    dispatch({ type: lost ? 'lost' : 'connected' })
    if (retryAfterConnecting || [snapshot, layout, settings].some((r) => r.status === 'rejected')) retryLater()
    else retryMs = RETRY_FIRST_MS
  }

  function lost() {
    if (connecting) return
    dispatch({ type: 'lost' })
    retryLater()
  }

  async function pullOrReconnect(pull: () => Promise<void>, failed: (error: unknown) => void) {
    if (state().connection === 'unreachable' && !connecting) return await connect()
    await pull().catch((error: unknown) => (connecting ? retryLater() : failed(error)))
  }

  const onPost = (event: string, handler: (payload: unknown) => void) => disposables.push(plugin.on(event, handler))
  onPost('snapshot.changed', () => void pullOrReconnect(pullSnapshot, lost))
  onPost('layout.changed', (payload) => {
    const { rev, saveFailed, saveSeq, saveWorker } = (payload ?? {}) as Record<string, unknown>
    if (typeof rev === 'number' && typeof saveFailed === 'number') {
      heardOfWrite({
        worker: typeof saveWorker === 'string' ? saveWorker : null,
        rev,
        failed: saveFailed !== 0,
        seq: typeof saveSeq === 'number' ? saveSeq : null,
      })
    } else void pullOrReconnect(pullLayout, layoutUnread)
  })
  onPost('refresh.progress', (payload) => {
    const { done, total } = (payload ?? {}) as Record<string, unknown>
    if (typeof done === 'number' && typeof total === 'number') dispatch({ type: 'progress', done, total })
  })

  let reportedAt = -Infinity

  return {
    connect,
    retryLater,
    async refresh() {
      if (state().connection === 'unreachable') return await connect()
      try {
        const outcome = (await plugin.request('refresh.now')) as unknown as RefreshOutcome
        if (!outcome.started && outcome.retryAfterMs !== undefined) dispatch({ type: 'refresh.refused', at: env.now() })
      } catch (error) {
        if (isUnreachable(error)) lost()
      }
    },
    edit: edits.edit,
    undo: edits.undo,
    reportWhenDue() {
      const now = env.now()
      if (now - reportedAt < REPORT_MS) return
      reportedAt = now
      plugin.request('presence.report', { panelId: env.panelId }).catch((error: unknown) => {
        if (isUnreachable(error)) lost()
      })
    },
    async itemHistory(botId, number) {
      let answer: unknown
      try {
        answer = await plugin.request('item.history', { botId, number })
      } catch (error) {
        // The worker answers `unavailable` also when only the item could not be read: connecting tells which.
        if (isUnreachable(error) && !disposed) void connect()
        throw error
      }
      return historyIn(answer)
    },
    async navigate(target) {
      try {
        return (await plugin.request('navigate', { target })) as unknown as NavigateAnswer
      } catch (error) {
        if (isUnreachable(error)) lost()
        throw error
      }
    },
    dispose() {
      disposed = true
      for (const d of disposables) d.dispose()
      if (retry !== null) env.clearTimeout(retry)
    },
  }
}

function snapshotIn(answer: unknown): Snapshot | null {
  const { snapshot, unchanged } = (answer ?? {}) as { snapshot?: Snapshot; unchanged?: boolean }
  if (unchanged === true) return null
  if (typeof snapshot !== 'object' || snapshot === null) throw new Error('snapshot.get answered without a snapshot')
  return snapshot
}

function historyIn(answer: unknown): ItemHistoryAnswer {
  const history = answer as ItemHistoryAnswer | null
  if (!Array.isArray(history?.events)) throw new Error('item.history answered without events')
  return history
}

function layoutIn(answer: unknown): Layout {
  const { layout } = (answer ?? {}) as { layout?: Layout }
  if (typeof layout !== 'object' || layout === null) throw new Error('layout.apply answered without a layout')
  return layout
}

const UNREACHABLE_CODES = ['unavailable', 'timeout', 'unknown_method']

function isUnreachable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code !== 'string' || UNREACHABLE_CODES.includes(code)
}

function coalesced(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let runAgain = false
  async function loop() {
    try {
      do {
        runAgain = false
        await run()
      } while (runAgain)
    } finally {
      running = null
    }
  }
  return () => {
    runAgain = true
    running ??= loop()
    return running
  }
}

if (typeof window !== 'undefined') {
  bootPanel({
    orca: window.orca,
    document: window.document,
    panelId: `board-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
    now: () => Date.now(),
    setTimeout: (cb, ms) => window.setTimeout(cb, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
    requestAnimationFrame: (cb) => window.requestAnimationFrame(cb),
  })
}
