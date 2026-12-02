// The panel's state and what its views show (docs/design.md 3, 5.4, 11). No DOM here.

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

export type PanelState = {
  ui: UiState
  boardFilter: BoardFilter
}

export type PanelEvent =
  | { type: 'ui.restored'; ui: UiState }
  | { type: 'tab.selected'; tab: Tab }
  | { type: 'score.picked'; target: ScoreTarget }
  | { type: 'filter.cleared' }

export function initialState(): PanelState {
  return { ui: DEFAULT_UI, boardFilter: null }
}

export function reduce(state: PanelState, event: PanelEvent): PanelState {
  switch (event.type) {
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
