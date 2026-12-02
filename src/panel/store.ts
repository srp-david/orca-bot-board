// The panel's state and what its views show (docs/design.md 3, 5.4, 11). No DOM here.
import type { Layout } from '../board/layout.ts'
import type { Score, Snapshot, SourceKind, SourceStatus } from '../protocol.ts'
import type { Language } from '../shared/i18n/index.ts'
import type { Undoable } from './board-edit.ts'

export type Tab = 'decisions' | 'board' | 'flows'
export const TABS: readonly Tab[] = ['decisions', 'board', 'flows']
export type BoardView = 'graph' | 'list'
const BOARD_VIEWS: readonly BoardView[] = ['graph', 'list']

/** `ui.v1` (design 5.4): what the panel remembers between openings. */
export type UiState = { schema: 1; tab: Tab; boardView: BoardView; collapsed: string[]; showSecondaryEdges: boolean }
type UiField = Exclude<keyof UiState, 'schema'>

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

/** The one menu or form that is open while editing (design 7.2, 7.3). */
export type EditSheet =
  | { kind: 'bot' | 'botParent' | 'botGroup' | 'botPlace'; botId: string }
  | { kind: 'group' | 'groupRename'; groupId: string }
  | { kind: 'groupCreate' | 'reset' }

export type Connection = 'starting' | 'connected' | 'unreachable'

export type PanelState = {
  connection: Connection
  snapshot: Snapshot | null
  layout: Layout | null
  settings: PanelSettings
  ui: UiState
  dirtyUiFields: ReadonlySet<UiField>
  boardFilter: BoardFilter
  /** The bot whose card is open, in either board view. */
  selectedBotId: string | null
  progress: { done: number; total: number } | null
  refreshRefusedAt: number | null
  /** Not stored: a panel that opens is locked, whatever `layout.locked` says (design 7.1). */
  editing: boolean
  sheet: EditSheet | null
  undoable: Undoable
  /** A layout edit that could not be saved. */
  saveFailed: boolean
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
  | { type: 'boardView.selected'; view: BoardView }
  | { type: 'secondaryEdges.toggled' }
  | { type: 'bot.selected'; botId: string }
  | { type: 'editing.toggled' }
  | { type: 'sheet.opened'; sheet: EditSheet }
  | { type: 'sheet.closed' }
  | { type: 'undo.changed'; undoable: Undoable }

export function initialState(): PanelState {
  return {
    connection: 'starting',
    snapshot: null,
    layout: null,
    settings: DEFAULT_SETTINGS,
    ui: DEFAULT_UI,
    dirtyUiFields: new Set(),
    boardFilter: null,
    selectedBotId: null,
    progress: null,
    refreshRefusedAt: null,
    editing: false,
    sheet: null,
    undoable: null,
    saveFailed: false,
    firstFailedAt: {},
  }
}

export function reduce(state: PanelState, event: PanelEvent): PanelState {
  switch (event.type) {
    case 'connected':
      return { ...state, connection: 'connected' }
    case 'lost':
      return { ...state, connection: 'unreachable', progress: null }
    case 'snapshot.received':
      return {
        ...state,
        snapshot: event.snapshot,
        selectedBotId: hasBot(event.snapshot, state.selectedBotId) ? state.selectedBotId : null,
        sheet: state.sheet !== null && 'botId' in state.sheet && !hasBot(event.snapshot, state.sheet.botId) ? null : state.sheet,
        firstFailedAt: Object.fromEntries(
          event.snapshot.sources.filter(isFailing).map((s) => [s.source, state.firstFailedAt[s.source] ?? event.at]),
        ),
      }
    case 'layout.received':
      return {
        ...state,
        layout: event.layout,
        sheet: state.sheet !== null && 'groupId' in state.sheet && !hasGroup(event.layout, state.sheet.groupId) ? null : state.sheet,
      }
    case 'progress':
      return { ...state, progress: event.done < event.total ? { done: event.done, total: event.total } : null }
    case 'refresh.refused':
      return { ...state, refreshRefusedAt: event.at }
    case 'settings.changed':
      return { ...state, settings: event.settings }
    case 'save.changed':
      return { ...state, saveFailed: event.failed }
    case 'ui.restored':
      return { ...state, ui: sameUnlessChanged(event.ui, dirtyValues(state)) }
    case 'tab.selected':
      return chooseUi(state, { tab: event.tab })
    case 'score.picked':
      return event.target.kind === 'needsYou'
        ? { ...chooseUi(state, { tab: 'decisions' }), boardFilter: null }
        : { ...chooseUi(state, { tab: 'board', boardView: 'list' }), boardFilter: event.target }
    case 'filter.cleared':
      return { ...state, boardFilter: null }
    case 'boardView.selected':
      return chooseUi(state, { boardView: event.view })
    case 'secondaryEdges.toggled':
      return chooseUi(state, { showSecondaryEdges: !state.ui.showSecondaryEdges })
    case 'bot.selected':
      return { ...state, selectedBotId: event.botId === state.selectedBotId ? null : event.botId }
    case 'editing.toggled':
      return { ...state, editing: !state.editing, sheet: null }
    case 'sheet.opened':
      return { ...state, sheet: event.sheet }
    case 'sheet.closed':
      return { ...state, sheet: null }
    case 'undo.changed':
      return { ...state, undoable: event.undoable }
  }
}

const hasBot = ({ bots }: Snapshot, botId: string | null) => bots.some((b) => b.id === botId)
const hasGroup = ({ groups }: Layout, groupId: string) => groups.some((g) => g.id === groupId)

function sameUnlessChanged(ui: UiState, changes: Partial<UiState>): UiState {
  const same = Object.entries(changes).every(([key, value]) => ui[key as keyof UiState] === value)
  return same ? ui : { ...ui, ...changes }
}

function chooseUi(state: PanelState, choice: Partial<Pick<UiState, UiField>>): PanelState {
  const fields = Object.keys(choice) as UiField[]
  const known = fields.every((field) => state.dirtyUiFields.has(field))
  return {
    ...state,
    ui: sameUnlessChanged(state.ui, choice),
    dirtyUiFields: known ? state.dirtyUiFields : new Set([...state.dirtyUiFields, ...fields]),
  }
}

function dirtyValues({ ui, dirtyUiFields }: PanelState): Partial<UiState> {
  return Object.fromEntries([...dirtyUiFields].map((field) => [field, ui[field]]))
}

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
  if (state.refreshRefusedAt !== null && now - state.refreshRefusedAt < JUST_READ_MS) return { kind: 'justRead' }
  if (state.progress !== null) return { kind: 'progress', ...state.progress }
  const readAt = (state.snapshot?.sources ?? []).flatMap((s) => s.lastOkAt ?? [])
  return readAt.length === 0 ? { kind: 'unread' } : { kind: 'ago', ms: Math.max(0, now - Math.max(...readAt)) }
}

export type Notice =
  | { kind: 'waiting' }
  | { kind: 'cliNotFound' }
  | { kind: 'runtimeUnavailable' }
  | { kind: 'saveFailed' }
  | { kind: 'source'; source: SourceKind; forMs: number }

const isFailing = (s: SourceStatus): boolean => !s.ok && s.error !== null

/** The one line worth showing (design 11), most important first; null keeps the header quiet. */
export function headerNotice(state: PanelState, now: number): Notice | null {
  if (state.connection === 'unreachable') return { kind: 'waiting' }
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

const NOT_KEPT_KEYS = new Set([...Object.keys(DEFAULT_UI), '__proto__', 'constructor', 'prototype'])

function unknownKeys(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || (raw as { schema?: unknown }).schema !== UI_SCHEMA) return {}
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !NOT_KEPT_KEYS.has(key)))
}

export type UiStorage = {
  isRead(): boolean
  load(): Promise<void>
  save(ui: UiState): Promise<void>
}

type Storage = { get(key: string): Promise<unknown>; set(key: string, value: UiState): Promise<unknown> }

/** Never rejects: when `ui.v1` cannot be read or written, the panel goes on with what it has. */
export function createUiStorage(storage: Storage, onRead: (ui: UiState) => void): UiStorage {
  let access: 'unread' | 'ours' | 'newer' = 'unread'
  let reading = false
  let readAsked = false
  let keptKeys: Record<string, unknown> = {}
  let wanted: UiState | null = null
  let saving = false

  async function load() {
    readAsked = true
    if (reading) return
    reading = true
    while (readAsked && access === 'unread') {
      readAsked = false
      let raw: unknown
      try {
        raw = await storage.get(UI_KEY)
      } catch {
        continue
      }
      const { ui, newer } = parseUi(raw)
      access = newer ? 'newer' : 'ours'
      keptKeys = unknownKeys(raw)
      onRead(ui)
    }
    reading = false
  }

  return {
    isRead: () => access !== 'unread',
    load,
    async save(ui) {
      if (access !== 'ours') return
      wanted = ui
      if (saving) return
      saving = true
      while (wanted !== null) {
        const next = wanted
        wanted = null
        try {
          await storage.set(UI_KEY, { ...keptKeys, ...next })
        } catch {
        }
      }
      saving = false
    },
  }
}
