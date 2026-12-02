// The panel's state and what its views show (docs/design.md 3, 5.4, 11). No DOM here.
import type { Snapshot, SourceKind, SourceStatus } from '../protocol.ts'

export type Tab = 'decisions' | 'board' | 'flows'
export const TABS: readonly Tab[] = ['decisions', 'board', 'flows']
export type BoardView = 'graph' | 'list'
const BOARD_VIEWS: readonly BoardView[] = ['graph', 'list']

/** `ui.v1` (design 5.4): what the panel remembers between openings. */
export type UiState = { schema: 1; tab: Tab; boardView: BoardView; collapsed: string[]; showSecondaryEdges: boolean }

export const UI_KEY = 'ui.v1'
const UI_SCHEMA = 1
export const DEFAULT_UI: UiState = { schema: UI_SCHEMA, tab: 'decisions', boardView: 'graph', collapsed: [], showSecondaryEdges: true }

/** What the board shows only, picked on the scoreboard (design 3.1). */
export type BoardFilter =
  | null
  | { kind: 'working' }
  | { kind: 'provider'; provider: string }
  | { kind: 'blocked' }
  | { kind: 'failed' }

export type ScoreTarget = { kind: 'needsYou' } | NonNullable<BoardFilter>

export type PanelSettings = { language: 'ko' | 'en' | 'auto'; animations: 'system' | 'off'; visibleSeconds: number }

export const DEFAULT_SETTINGS: PanelSettings = { language: 'ko', animations: 'system', visibleSeconds: 20 }

/** `starting`: no answer yet, and no failure either. `waiting`: the worker could not be reached. */
export type Connection = 'starting' | 'connected' | 'waiting'

export type PanelState = {
  connection: Connection
  snapshot: Snapshot | null
  settings: PanelSettings
  ui: UiState
  boardFilter: BoardFilter
  /** A layout edit (#15) that could not be saved. */
  saveFailed: boolean
  /** When the panel first saw each source that is failing now fail. */
  firstFailedAt: Partial<Record<SourceKind, number>>
}

export type PanelEvent =
  | { type: 'connected' }
  | { type: 'lost' }
  | { type: 'snapshot.received'; snapshot: Snapshot; at: number }
  | { type: 'settings.changed'; settings: PanelSettings }
  | { type: 'save.changed'; failed: boolean }
  | { type: 'ui.restored'; ui: UiState }
  | { type: 'tab.selected'; tab: Tab }
  | { type: 'score.picked'; target: ScoreTarget }
  | { type: 'filter.cleared' }

export function initialState(): PanelState {
  return {
    connection: 'starting',
    snapshot: null,
    settings: DEFAULT_SETTINGS,
    ui: DEFAULT_UI,
    boardFilter: null,
    saveFailed: false,
    firstFailedAt: {},
  }
}

export function reduce(state: PanelState, event: PanelEvent): PanelState {
  switch (event.type) {
    case 'connected':
      return { ...state, connection: 'connected' }
    case 'lost':
      return { ...state, connection: 'waiting' }
    case 'snapshot.received':
      return {
        ...state,
        snapshot: event.snapshot,
        firstFailedAt: Object.fromEntries(
          event.snapshot.sources.filter(isFailing).map((s) => [s.source, state.firstFailedAt[s.source] ?? event.at]),
        ),
      }
    case 'settings.changed':
      return { ...state, settings: event.settings }
    case 'save.changed':
      return { ...state, saveFailed: event.failed }
    case 'ui.restored':
      return { ...state, ui: { ...event.ui, ...changedFromDefault(state.ui) } }
    case 'tab.selected':
      return { ...state, ui: { ...state.ui, tab: event.tab } }
    case 'score.picked':
      return event.target.kind === 'needsYou'
        ? { ...state, ui: { ...state.ui, tab: 'decisions' }, boardFilter: null }
        : { ...state, ui: { ...state.ui, tab: 'board', boardView: 'list' }, boardFilter: event.target }
    case 'filter.cleared':
      return { ...state, boardFilter: null }
  }
}

function changedFromDefault(ui: UiState): Partial<UiState> {
  return Object.fromEntries(Object.entries(ui).filter(([key, value]) => value !== DEFAULT_UI[key as keyof UiState]))
}

// --- The quiet header line --------------------------------------------------------------------

export type Notice =
  | { kind: 'waiting' }
  | { kind: 'cliNotFound' }
  | { kind: 'runtimeUnavailable' }
  | { kind: 'saveFailed' }
  | { kind: 'source'; source: SourceKind; forMs: number }

const isFailing = (s: SourceStatus): boolean => !s.ok && s.error !== null

/** The one line worth showing (design 11), most important first; null keeps the header quiet. */
export function headerNotice(state: PanelState, now: number): Notice | null {
  if (state.connection === 'waiting') return { kind: 'waiting' }
  const failing = (state.snapshot?.sources ?? []).filter(isFailing)
  const anyWith = (code: string) => failing.some((s) => s.error?.code === code)
  if (anyWith('not_found')) return { kind: 'cliNotFound' }
  if (anyWith('runtime_unavailable')) return { kind: 'runtimeUnavailable' }
  if (state.saveFailed) return { kind: 'saveFailed' }
  const allowedMs = state.settings.visibleSeconds * 2 * 1000
  for (const { source, lastOkAt } of failing) {
    const forMs = now - (lastOkAt ?? state.firstFailedAt[source] ?? now)
    if (forMs > allowedMs) return { kind: 'source', source, forMs }
  }
  return null
}

// --- ui.v1 ------------------------------------------------------------------------------------

/** A stored `ui.v1`; `newer` is a schema this panel does not know, whose value is not its to replace. */
export function parseUi(raw: unknown): { ui: UiState; newer: boolean } {
  const fallback = (newer: boolean) => ({ ui: DEFAULT_UI, newer })
  if (typeof raw !== 'object' || raw === null) return fallback(false)
  const { schema, tab, boardView, collapsed, showSecondaryEdges } = raw as Record<string, unknown>
  if (typeof schema === 'number' && schema > UI_SCHEMA) return fallback(true)
  if (
    schema !== UI_SCHEMA ||
    !TABS.includes(tab as Tab) ||
    !BOARD_VIEWS.includes(boardView as BoardView) ||
    !Array.isArray(collapsed) ||
    !collapsed.every((id) => typeof id === 'string') ||
    typeof showSecondaryEdges !== 'boolean'
  ) {
    return fallback(false)
  }
  return { ui: { schema, tab: tab as Tab, boardView: boardView as BoardView, collapsed, showSecondaryEdges }, newer: false }
}

export type UiStorage = {
  load(): Promise<UiState>
  save(ui: UiState): Promise<void>
}

type Storage = { get(key: string): Promise<unknown>; set(key: string, value: UiState): Promise<unknown> }

/** Never rejects: when `ui.v1` cannot be read or written, the panel goes on with what it has. */
export function createUiStorage(storage: Storage): UiStorage {
  let access: 'unread' | 'ours' | 'newer' = 'unread'
  let wanted: UiState | null = null
  let saving = false

  async function read(): Promise<UiState> {
    const { ui, newer } = parseUi(await storage.get(UI_KEY))
    access = newer ? 'newer' : 'ours'
    return ui
  }

  return {
    async load() {
      try {
        return await read()
      } catch {
        return DEFAULT_UI
      }
    },
    async save(ui) {
      wanted = ui
      if (saving) return
      saving = true
      while (wanted !== null) {
        const next = wanted
        wanted = null
        try {
          if (access === 'unread') await read()
          if (access === 'ours') await storage.set(UI_KEY, next)
        } catch {
          // Kept in memory only; the next save tries again.
        }
      }
      saving = false
    },
  }
}
