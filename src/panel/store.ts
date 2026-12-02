// The panel's state and what its views show (docs/design.md 3, 5.4, 11). No DOM here.
import type { Layout } from '../board/layout.ts'
import type { Score, Snapshot, SourceKind, SourceStatus } from '../protocol.ts'
import type { Language } from '../shared/i18n/index.ts'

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
  layout: Layout | null
  settings: PanelSettings
  ui: UiState
  boardFilter: BoardFilter
  /** A refresh going on: how much has been read again. */
  progress: { done: number; total: number } | null
  /** When a refresh was last refused because everything had just been read. */
  refusedAt: number | null
  /** A layout edit (#15) that could not be saved. */
  saveFailed: boolean
  /** When the panel first saw each source that is failing now fail. */
  firstFailedAt: Partial<Record<SourceKind, number>>
}

export type PanelEvent =
  | { type: 'connected' }
  | { type: 'lost' }
  | { type: 'snapshot.received'; snapshot: Snapshot; at: number }
  | { type: 'layout.received'; layout: Layout }
  | { type: 'progress'; done: number; total: number }
  | { type: 'refresh.refused'; at: number }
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
    layout: null,
    settings: DEFAULT_SETTINGS,
    ui: DEFAULT_UI,
    boardFilter: null,
    progress: null,
    refusedAt: null,
    saveFailed: false,
    firstFailedAt: {},
  }
}

export function reduce(state: PanelState, event: PanelEvent): PanelState {
  switch (event.type) {
    case 'connected':
      return { ...state, connection: 'connected' }
    case 'lost':
      return { ...state, connection: 'waiting', progress: null }
    case 'snapshot.received':
      return {
        ...state,
        snapshot: event.snapshot,
        firstFailedAt: Object.fromEntries(
          event.snapshot.sources.filter(isFailing).map((s) => [s.source, state.firstFailedAt[s.source] ?? event.at]),
        ),
      }
    case 'layout.received':
      return { ...state, layout: event.layout }
    case 'progress':
      return { ...state, progress: event.done < event.total ? { done: event.done, total: event.total } : null }
    case 'refresh.refused':
      return { ...state, refusedAt: event.at }
    case 'settings.changed':
      return { ...state, settings: event.settings }
    case 'save.changed':
      return { ...state, saveFailed: event.failed }
    case 'ui.restored':
      return { ...state, ui: withChanges(event.ui, changedFromDefault(state.ui)) }
    case 'tab.selected':
      return { ...state, ui: withChanges(state.ui, { tab: event.tab }) }
    case 'score.picked':
      return event.target.kind === 'needsYou'
        ? { ...state, ui: withChanges(state.ui, { tab: 'decisions' }), boardFilter: null }
        : { ...state, ui: withChanges(state.ui, { tab: 'board', boardView: 'list' }), boardFilter: event.target }
    case 'filter.cleared':
      return { ...state, boardFilter: null }
  }
}

/** `ui` itself when nothing in it changes, so there is nothing to save. */
function withChanges(ui: UiState, changes: Partial<UiState>): UiState {
  const same = Object.entries(changes).every(([key, value]) => ui[key as keyof UiState] === value)
  return same ? ui : { ...ui, ...changes }
}

function changedFromDefault(ui: UiState): Partial<UiState> {
  return Object.fromEntries(Object.entries(ui).filter(([key, value]) => value !== DEFAULT_UI[key as keyof UiState]))
}

// --- Scoreboard and update time ---------------------------------------------------------------

/** The providers with something running, the busiest first. */
export function busyProviders(score: Score): { provider: string; count: number }[] {
  return Object.entries(score.byProvider)
    .map(([provider, count]) => ({ provider, count }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count || (a.provider < b.provider ? -1 : 1))
}

export type Updated =
  | { kind: 'justRead' }
  | { kind: 'progress'; done: number; total: number }
  | { kind: 'unread' }
  | { kind: 'ago'; ms: number }

const JUST_READ_MS = 3_000

/** What stands by the refresh button (design 8.4). */
export function updatedView(state: PanelState, now: number): Updated {
  if (state.refusedAt !== null && now - state.refusedAt < JUST_READ_MS) return { kind: 'justRead' }
  if (state.progress !== null) return { kind: 'progress', ...state.progress }
  const readAt = (state.snapshot?.sources ?? []).flatMap((s) => s.lastOkAt ?? [])
  return readAt.length === 0 ? { kind: 'unread' } : { kind: 'ago', ms: Math.max(0, now - Math.max(...readAt)) }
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

// --- Settings ---------------------------------------------------------------------------------

/** The plugin's settings (design 5.4); a value out of the manifest's range is its default. */
export function parseSettings(raw: Record<string, unknown>): PanelSettings {
  const { language, animations, visibleSeconds } = raw
  const inRange = Number.isInteger(visibleSeconds) && (visibleSeconds as number) >= 15 && (visibleSeconds as number) <= 120
  return {
    language: language === 'ko' || language === 'en' || language === 'auto' ? language : DEFAULT_SETTINGS.language,
    animations: animations === 'system' || animations === 'off' ? animations : DEFAULT_SETTINGS.animations,
    visibleSeconds: inRange ? (visibleSeconds as number) : DEFAULT_SETTINGS.visibleSeconds,
  }
}

/** `auto` follows Orca's display language, a BCP-47 tag. */
export function screenLanguage(setting: PanelSettings['language'], locale: string): Language {
  if (setting !== 'auto') return setting
  return /^ko\b/i.test(locale) ? 'ko' : 'en'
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
