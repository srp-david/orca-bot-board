// Panel entry: joins the frame API, the state and the views (docs/design.md 8.5, 9, 11).
import type { Disposable, OrcaFrameApi } from 'orca/frame'
import type { Layout } from '../board/layout.ts'
import type { Snapshot } from '../protocol.ts'
import type { RefreshOutcome } from '../schedule/scheduler.ts'
import { setLanguage } from '../shared/i18n/index.ts'
import {
  createUiStorage, initialState, parseSettings, reduce, screenLanguage, type PanelEvent,
  type PanelSettings, type PanelState,
} from './store.ts'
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
  const disposables: Disposable[] = []
  let disposed = false
  let state = initialState()

  // --- State and views

  const uiStorage = createUiStorage(orca.storage)
  const scoreboard = createScoreboard(document, (target) => dispatch({ type: 'score.picked', target }))
  const header = createHeader(document, {
    selectTab: (tab) => dispatch({ type: 'tab.selected', tab }),
    refresh: () => void refresh(),
  })
  const tabPanels = createTabPanels(document, () => dispatch({ type: 'filter.cleared' }))
  document.body.append(scoreboard.el, header.el, ...tabPanels.els)

  function render() {
    scoreboard.update(state)
    header.update(state, env.now())
    tabPanels.update(state)
  }

  function dispatch(event: PanelEvent) {
    if (disposed) return
    const before = state.ui
    state = reduce(state, event)
    const restored = event.type === 'ui.restored' && state.ui === event.ui
    if (state.ui !== before && !restored) void uiStorage.save(state.ui)
    render()
  }

  // --- Settings

  let settingsRead = false
  let settingsTurn = 0

  async function readSettings() {
    settingsRead = false
    const turn = ++settingsTurn
    const settings = parseSettings(await orca.settings.get())
    if (disposed || turn !== settingsTurn) return
    settingsRead = true
    applySettings(settings)
  }

  function applySettings(settings: PanelSettings) {
    const language = screenLanguage(settings.language, orca.locale)
    setLanguage(language)
    document.documentElement.setAttribute('lang', language)
    document.documentElement.setAttribute('data-animations', settings.animations)
    dispatch({ type: 'settings.changed', settings })
  }

  disposables.push(orca.settings.onDidChange(() => void readSettings().catch(scheduleRetry)))

  // --- Worker

  /** A worker that started again counts revs from 1: a rev from before it says nothing. */
  let haveRev: number | null = null

  const pullSnapshot = singleFlight(async () => {
    const answer = await orca.plugin.request('snapshot.get', haveRev === null ? {} : { haveRev })
    const snapshot = snapshotIn(answer)
    if (snapshot === null) return
    haveRev = snapshot.rev
    dispatch({ type: 'snapshot.received', snapshot, at: env.now() })
  })

  const pullLayout = singleFlight(async () => {
    const layout = (await orca.plugin.request('layout.get')) as unknown as Layout
    dispatch({ type: 'layout.received', layout })
  })

  let connecting = false
  let retry: unknown = null
  let retryMs = RETRY_FIRST_MS

  function scheduleRetry() {
    if (disposed || connecting || retry !== null) return
    retry = env.setTimeout(() => void connect(), retryMs)
    retryMs = Math.min(RETRY_MAX_MS, retryMs * 2)
  }

  async function connect() {
    if (connecting) return
    if (retry !== null) env.clearTimeout(retry)
    retry = null
    connecting = true
    haveRev = null
    const [snapshot, layout, settings] = await Promise.allSettled([
      pullSnapshot(),
      pullLayout(),
      settingsRead ? undefined : readSettings(),
    ])
    connecting = false
    const lost = snapshot.status === 'rejected' || (layout.status === 'rejected' && isUnreachable(layout.reason))
    dispatch({ type: lost ? 'lost' : 'connected' })
    if ([snapshot, layout, settings].some((r) => r.status === 'rejected')) scheduleRetry()
    else retryMs = RETRY_FIRST_MS
  }

  function lost() {
    if (connecting) return
    dispatch({ type: 'lost' })
    scheduleRetry()
  }

  /** Gets what changed; while waiting, hearing of a change is a sign the worker is back. */
  async function changed(pull: () => Promise<void>, failed: (error: unknown) => void) {
    if (state.connection === 'waiting') return await connect()
    await pull().catch(failed)
  }

  const onPost = (event: string, handler: (payload: unknown) => void) => disposables.push(orca.plugin.on(event, handler))
  onPost('snapshot.changed', () => void changed(pullSnapshot, lost))
  onPost('layout.changed', () => void changed(pullLayout, (error) => (isUnreachable(error) ? lost() : scheduleRetry())))
  onPost('refresh.progress', (payload) => {
    const { done, total } = (payload ?? {}) as Record<string, unknown>
    if (typeof done === 'number' && typeof total === 'number') dispatch({ type: 'progress', done, total })
  })

  async function refresh() {
    if (state.connection === 'waiting') return await connect()
    try {
      const outcome = (await orca.plugin.request('refresh.now')) as unknown as RefreshOutcome
      if (outcome.retryAfterMs !== undefined) dispatch({ type: 'refresh.refused', at: env.now() })
    } catch (error) {
      if (isUnreachable(error)) lost()
    }
  }

  // --- While it is drawn

  let tick: unknown = null
  let reportedAt = -Infinity

  function report(now: number) {
    reportedAt = now
    orca.plugin.request('presence.report', { panelId: env.panelId }).catch((error: unknown) => {
      if (isUnreachable(error)) lost()
    })
  }

  // Orca does not say whether a panel is shown; a hidden one gets no animation frames (design 8.5).
  // So the next tick is set from a frame only, and everything stops with the frames.
  function onFrame() {
    if (disposed) return
    const now = env.now()
    if (now - reportedAt >= REPORT_MS) report(now)
    render()
    tick = env.setTimeout(() => env.requestAnimationFrame(onFrame), TICK_MS)
  }

  applySettings(state.settings)
  void uiStorage.load().then((ui) => dispatch({ type: 'ui.restored', ui }))
  void connect()
  env.requestAnimationFrame(onFrame)

  return {
    state: () => state,
    dispatch,
    dispose() {
      disposed = true
      for (const d of disposables) d.dispose()
      for (const timer of [tick, retry]) if (timer !== null) env.clearTimeout(timer)
    },
  }
}

/** The Snapshot in a `snapshot.get` answer, null when it is unchanged. */
function snapshotIn(answer: unknown): Snapshot | null {
  const { snapshot, unchanged } = (answer ?? {}) as { snapshot?: Snapshot; unchanged?: boolean }
  if (unchanged === true) return null
  if (typeof snapshot !== 'object' || snapshot === null) throw new Error('snapshot.get answered without a snapshot')
  return snapshot
}

const UNREACHABLE_CODES: unknown[] = ['unavailable', 'timeout', 'unknown_method', undefined]

/** Whether the request never got to a running worker, rather than being refused by it. */
function isUnreachable(error: unknown): boolean {
  return UNREACHABLE_CODES.includes((error as { code?: unknown } | null)?.code)
}

/** Runs `run` one at a time; asked for while it runs, it runs once more after. */
function singleFlight(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let again = false
  async function loop() {
    try {
      do {
        again = false
        await run()
      } while (again)
    } finally {
      running = null
    }
  }
  return () => {
    again = true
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
