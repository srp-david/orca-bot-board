// SnapshotBuilder (docs/design.md 4.1, 5.1): parsed CLI reads in, the panel's Snapshot out.
// Pure: no Node modules, no host calls, no clock. Everything it needs comes in as arguments.
import type { BotAvatarMeta } from '../avatars.ts'
import type { Agent, Automation, Bot, CorrelationConfidence, Edge, Flow, Item, Party, Score, Signal, Snapshot, SourceKind, SourceStatus, Structure } from '../protocol.ts'
import type {
  RawAutomationsList,
  RawBotChat,
  RawBotChats,
  RawBotItemList,
  RawBotItemShow,
  RawBotList,
  RawBotWorkList,
  RawItem,
  RawOrchestrationInbox,
  RawOrchestrationWorkerList,
  RawWorkItem,
  RawWorker,
  RawWorktree,
  RawWorktreePs,
} from './guards.ts'
import { truncate } from '../shared/text.ts'
import { correlateItems } from './correlate.ts'
import { detectSignals, hasFailureAttention } from './signals.ts'

// --- Input ----------------------------------------------------------------------------------

/**
 * One read of one source. `data` is the last good parse (null when never read well); `error` is
 * the latest failure. Both set means "showing the last good value, but failing now" (design 11).
 */
export type SourceRead<T> = {
  data: T | null
  lastOkAt: number | null
  error: { code: string; message: string } | null
}

/** Reads keyed by bot id (items, work, chats) or by item number in decimal (itemDetails). */
export type SourceReads<T> = Record<string, SourceRead<T> | null | undefined>

/** The nine reads, keyed by `SourceKind`. A missing or null source has not been read. */
export type RawInput = {
  bots?: SourceRead<RawBotList> | null
  items?: SourceReads<RawBotItemList> | null
  itemDetails?: SourceReads<RawBotItemShow> | null
  work?: SourceReads<RawBotWorkList> | null
  chats?: SourceReads<RawBotChats> | null
  worktrees?: SourceRead<RawWorktreePs> | null
  automations?: SourceRead<RawAutomationsList> | null
  inbox?: SourceRead<RawOrchestrationInbox> | null
  workers?: SourceRead<RawOrchestrationWorkerList> | null
}

export type Relations = { edges: Edge[]; structure: Structure }

// --- Text -----------------------------------------------------------------------------------

/** Code-point limits from design 5.1; text with no limit there gets `other`. */
const LIMIT = {
  specialty: 150,
  itemTitle: 140,
  question: 4000,
  agentTitle: 120,
  subject: 120,
  other: 160,
} as const

/**
 * Where a local path starts, whatever comes before it (`-I`, `/I`, `--out=`, `(`, a letter...):
 * a drive letter (`C:\`, or `c:/` not followed by another `/`, so the `s://` of `ssh://` is not
 * one), a UNC share (`\\server\`, or `//server/` as Windows also takes it, unless right after a
 * URL scheme's colon), a folder under a home (`/Users/`, `\Users\`, `/home/`, `/root/`) or `~/`.
 */
const PATH_START = String.raw`(?:[A-Za-z]:(?:\\|/(?!/))|(?:\\\\|(?<![A-Za-z][A-Za-z0-9+.\-]*:)//)[^\s\\/]+[\\/]|[\\/](?:Users|home|root)[\\/]|~[\\/])`

/**
 * The rest of a path's candidate after its start: up to a space, a quote, `<`, `>` or the end of
 * the text, whatever letters it holds. Brackets, parentheses and marks inside it all stay in;
 * `pathLength` then trims only its end.
 */
const PATH_REST = String.raw`[^\s"'${'`'}<>]*`

/** A bare path's candidate. */
const BARE_PATH = `${PATH_START}${PATH_REST}`

/** A `file:` URL's candidate (`file:///`, `file://server/`...), ending where a bare path's does. */
const FILE_URL = `file:${PATH_REST}`

/** Sentence marks that, at a path's end, belong to the sentence and not to the path. */
const SENTENCE_MARKS = ',;:.!?'

const count = (text: string, c: string): number => text.split(c).length - 1

/**
 * How much of a path or `file:` URL candidate is the path, trimmed from its end only, again and
 * again: a sentence mark (`open C:\x.ts: denied`), or a `)` or `]` that has fewer openers than closers in
 * what is left (`[file](C:/x)`). A bracket anywhere else is part of a folder name (`[id]`,
 * `rev(1)`, `part]two`), and text joined to the path without a space goes with it. A path's
 * start ends in a slash, so it is never cut; a `file:` can be, which `hidePath` looks at.
 */
function pathLength(match: string): number {
  let end = match.length
  for (;;) {
    const kept = match.slice(0, end)
    const c = kept[end - 1]
    if (SENTENCE_MARKS.includes(c)) end--
    else if (c === ')' && count(kept, ')') > count(kept, '(')) end--
    else if (c === ']' && count(kept, ']') > count(kept, '[')) end--
    else return end
  }
}

/**
 * A path or `file:` URL candidate shown as `~`, followed by the marks and closers `pathLength` left
 * out. A `file:` with nothing kept after it is the word in a sentence (`Missing file: x`), not a URL.
 */
function hidePath(match: string): string {
  const end = pathLength(match)
  return end <= 'file:'.length && /^file:/i.test(match) ? match : `~${match.slice(end)}`
}

/**
 * The characters an http(s) URL in text may hold: RFC 3986's, less the quote `'`, `)` and `]`, since
 * a quote, a Markdown link or a bracket that closes ends the URL there (`<`, `>`, `"`, a space and a
 * backslash are not URL characters at all). So a local path right after a URL is still found.
 */
const URL_CHARS = String.raw`[A-Za-z0-9\-._~:/?#[@!$&(*+,;=%]*`

/**
 * Scanned left to right, the first that matches at a place wins:
 * 1. an `http://` or `https://` URL, which is not a local path and is kept whole, `~/` and all;
 * 2. a `file:` URL, hidden as far as `pathLength` says, as a bare path is;
 * 3. a local path in quotes (`"`, `'`, `` ` ``), hidden up to the closing quote, so a folder name
 *    with a space goes too;
 * 4. a bare local path, hidden as far as `pathLength` says.
 * A hidden part becomes `~` (design 11, 12.4), so what is left never looks like a path again.
 */
const PATH_OR_URL = new RegExp(
  [
    String.raw`(https?://${URL_CHARS})`,
    FILE_URL,
    String.raw`(["'${'`'}])${PATH_START}[^\r\n]*?\2`,
    BARE_PATH,
  ].join('|'),
  'gi',
)

const hidePaths = (text: string): string =>
  text.replace(PATH_OR_URL, (match, url: string | undefined, quote: string | undefined) =>
    url !== undefined ? url : quote !== undefined ? `${quote}~${quote}` : hidePath(match),
  )

/** Every text bound for the panel goes through here: paths hidden first, then cut to `max`. */
function clean(text: string, max: number): string {
  return truncate(hidePaths(text), max)
}

/** Ids are not cut, but they still must not carry a local path. */
const cleanId = hidePaths

/** The first non-empty line; CR, LF and CRLF all end a line (design 12.4: only that line is sent). */
function firstLine(text: string): string {
  return (text.split(/\r\n|\r|\n/).find((line) => line.trim() !== '') ?? '').trim()
}

// --- Keys -----------------------------------------------------------------------------------

/** 32-bit FNV-1a over UTF-16 code units, as 8 hex digits. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * The opaque `Agent.key` (design 9, `navigate`): a short hash of the agent's `paneKey` or the
 * worker's `dispatchId`, so no path or raw id reaches the panel. The Navigator hashes its
 * candidates the same way to find the target again.
 */
export function agentKey(kind: Agent['kind'], sourceId: string): string {
  return `${kind === 'agent' ? 'ag' : 'wk'}-${fnv1a(sourceId)}`
}

// --- Indexes over the reads -----------------------------------------------------------------

const OPEN_STATUSES: readonly Item['status'][] = ['needs_you', 'in_progress', 'waiting', 'planned']
const isOpen = (status: string): status is Item['status'] => (OPEN_STATUSES as readonly string[]).includes(status)

const data = <T>(read: SourceRead<T> | null | undefined): T | null => read?.data ?? null

/** What the reads say about bots, chats, dispatches and workspaces, by raw id. */
type Index = {
  /** Bot ids in bot-list order; without a bot list, the ids the per-bot reads are keyed by. */
  botIds: string[]
  botByNameOrId: Map<string, string>
  /** The bot whose chat list holds the chat id; `null` when more than one bot lists it. */
  botOfChat: Map<string, string | null>
  botOfDispatch: Map<string, string>
  workOfDispatch: Map<string, RawWorkItem>
  worktrees: RawWorktree[]
  worktreeById: Map<string, RawWorktree>
}

function indexReads(raw: RawInput): Index {
  const botList = data(raw.bots)
  const botIds = botList
    ? botList.bots.map((b) => b.id)
    : [...new Set([raw.items, raw.work, raw.chats].flatMap((reads) => Object.keys(reads ?? {})))].sort()

  const botByNameOrId = new Map<string, string>()
  for (const bot of botList?.bots ?? []) {
    botByNameOrId.set(bot.id, bot.id)
    if (!botByNameOrId.has(bot.name)) botByNameOrId.set(bot.name, bot.id)
  }

  const botOfChat = new Map<string, string | null>()
  const botOfDispatch = new Map<string, string>()
  const workOfDispatch = new Map<string, RawWorkItem>()
  for (const botId of botIds) {
    for (const chat of data(raw.chats?.[botId])?.chats ?? []) {
      const seen = botOfChat.get(chat.id)
      botOfChat.set(chat.id, seen === undefined || seen === botId ? botId : null)
    }
    for (const work of data(raw.work?.[botId])?.items ?? []) {
      if (work.dispatchId === null) continue
      botOfDispatch.set(work.dispatchId, botId)
      workOfDispatch.set(work.dispatchId, work)
    }
  }

  const worktrees = (data(raw.worktrees)?.worktrees ?? []).filter((w) => !w.isArchived)
  return {
    botIds,
    botByNameOrId,
    botOfChat,
    botOfDispatch,
    workOfDispatch,
    worktrees,
    worktreeById: new Map(worktrees.map((w) => [w.worktreeId, w])),
  }
}

// --- Items ----------------------------------------------------------------------------------

const LINK_KINDS: readonly Item['links'][number]['kind'][] = ['dispatch', 'pr', 'automation', 'url']

function toItem(rawItem: RawItem & { status: Item['status'] }, botId: string): Item {
  const lastActivityAt = rawItem.lastActivityAt ?? rawItem.updatedAt ?? rawItem.createdAt ?? 0
  const q = rawItem.status === 'needs_you' ? rawItem.question : null
  return {
    uid: cleanId(rawItem.uid),
    number: rawItem.number,
    botId: cleanId(botId),
    title: clean(rawItem.title, LIMIT.itemTitle),
    status: rawItem.status,
    chat: rawItem.chat
      ? { id: cleanId(rawItem.chat.id), kind: rawItem.chat.kind === 'home' ? 'home' : 'chat', title: clean(rawItem.chat.title, LIMIT.other) }
      : { id: '', kind: 'chat', title: '' },
    madeByBotId: rawItem.madeBy ? cleanId(rawItem.madeBy.botId) : null,
    question: q
      ? {
          eventId: cleanId(q.eventId),
          text: clean(q.text, LIMIT.question),
          gist: clean(q.gist, LIMIT.other),
          decisions: q.decisions.map((d) => ({
            question: clean(d.question, LIMIT.other),
            replies: d.replies.map((r) =>
              r.detail === undefined
                ? { label: clean(r.label, LIMIT.other), recommended: r.recommended }
                : { label: clean(r.label, LIMIT.other), detail: clean(r.detail, LIMIT.other), recommended: r.recommended },
            ),
            multi: d.multi,
          })),
        }
      : null,
    wait: rawItem.wait ? { text: clean(rawItem.wait.text, LIMIT.other), at: rawItem.wait.at } : null,
    links: rawItem.links.flatMap((link) => {
      const kind = LINK_KINDS.find((k) => k === link.kind)
      if (kind === undefined || cleanId(link.ref) !== link.ref) return []
      return [
        {
          kind,
          ref: link.ref,
          ...(link.state === null ? {} : { state: clean(link.state, LIMIT.other) }),
          ...(link.title === null ? {} : { title: clean(link.title, LIMIT.other) }),
        },
      ]
    }),
    lastActivityAt,
    createdAt: rawItem.createdAt ?? lastActivityAt,
    related: [],
  }
}

const STATUS_RANK: Record<Item['status'], number> = { needs_you: 0, in_progress: 1, waiting: 2, planned: 3 }

/** Needs you first, then in progress, waiting, planned; oldest activity first within each. */
function compareItems(a: Item, b: Item): number {
  return (
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    a.lastActivityAt - b.lastActivityAt ||
    a.number - b.number ||
    (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0)
  )
}

/** The open items, and each one's title as the CLI gave it: whole, with its local paths. */
function buildItems(raw: RawInput, index: Index): { items: Item[]; rawTitles: ReadonlyMap<Item, string> } {
  const rawTitles = new Map<Item, string>()
  for (const botId of index.botIds) {
    for (const rawItem of data(raw.items?.[botId])?.items ?? []) {
      const status = rawItem.status
      if (isOpen(status)) rawTitles.set(toItem({ ...rawItem, status }, botId), rawItem.title)
    }
  }
  return { items: [...rawTitles.keys()].sort(compareItems), rawTitles }
}

function withRelated(items: Item[], flows: Flow[], rawTitles: ReadonlyMap<Item, string>): Item[] {
  const fullTitles = new Map([...rawTitles].map(([item, title]) => [item, hidePaths(title)]))
  const correlations = correlateItems(items, flows, fullTitles)
  return items.map((item) => {
    const found = correlations.get(item.uid)
    return found === undefined ? item : { ...item, related: found.related, relatedConfidence: found.confidence }
  })
}

// --- Agents and workers ---------------------------------------------------------------------

const AGENT_STATES: readonly Agent['state'][] = ['working', 'blocked', 'waiting', 'done', 'failed']
const agentState = (state: string): Agent['state'] => AGENT_STATES.find((s) => s === state) ?? 'unknown'

/**
 * `orchestration worker-list` state, liveness and outcome to one agent state. A failure in state or
 * outcome wins, then a finished state. A `ready` worker is working only while its liveness is the
 * observed `live`; once `exited` its outcome says how it ended, and any other or missing liveness
 * is unknown.
 */
function workerState(worker: RawWorker): Agent['state'] {
  if (worker.state === 'failed' || worker.outcome === 'failed') return 'failed'
  if (worker.state === 'succeeded' || worker.state === 'stopped') return 'done'
  if (worker.state !== 'ready') return 'unknown'
  if (worker.liveness === 'live') return 'working'
  if (worker.liveness === 'exited' && (worker.outcome === 'success' || worker.outcome === 'succeeded')) return 'done'
  return 'unknown'
}

/** `bot work list` item state (`working` | `completed`). */
const workItemState = (state: string): Agent['state'] =>
  state === 'working' ? 'working' : state === 'completed' ? 'done' : 'unknown'

function botOfWorktree(worktree: RawWorktree, index: Index): string | null {
  return worktree.bot === null ? null : (index.botByNameOrId.get(worktree.bot) ?? null)
}

/** A worker's workspace may be a worktree id, which holds a path: show that worktree's name. */
function workspaceName(workspace: string | null, index: Index): string {
  if (workspace === null) return ''
  return clean(index.worktreeById.get(workspace)?.displayName ?? workspace, LIMIT.other)
}

function buildAgents(raw: RawInput, index: Index): Agent[] {
  const agents: Agent[] = []
  for (const worktree of index.worktrees) {
    for (const a of worktree.agents) {
      const state = agentState(a.state)
      // A session that two bots list falls back to the worktree's bot, as one with no session does.
      const botId = (a.orcaSessionId === null ? undefined : index.botOfChat.get(a.orcaSessionId)) ?? botOfWorktree(worktree, index)
      agents.push({
        key: agentKey('agent', a.paneKey),
        botId: botId === null ? null : cleanId(botId),
        kind: 'agent',
        provider: clean(a.agentType ?? 'unknown', LIMIT.other),
        state,
        title: clean(a.taskTitle ?? a.displayName ?? '', LIMIT.agentTitle),
        workspace: clean(worktree.displayName, LIMIT.other),
        since: a.stateStartedAt,
        canFocus: a.hasLivePty ?? state !== 'done',
      })
    }
  }

  const listed = new Set<string>()
  for (const w of data(raw.workers)?.workers ?? []) {
    listed.add(w.dispatchId)
    const work = index.workOfDispatch.get(w.dispatchId)
    const botId = index.botOfDispatch.get(w.dispatchId)
    agents.push({
      key: agentKey('worker', w.dispatchId),
      botId: botId === undefined ? null : cleanId(botId),
      kind: 'worker',
      provider: clean(w.agent ?? work?.agent ?? 'unknown', LIMIT.other),
      state: workerState(w),
      title: clean(work?.title ?? '', LIMIT.agentTitle),
      workspace: workspaceName(w.workspace, index),
      since: work?.startedAt ?? null,
      canFocus: w.terminal !== null && w.terminalState === 'active',
    })
  }

  // Dispatches a bot started that the current run's worker list does not show.
  for (const botId of index.botIds) {
    for (const work of data(raw.work?.[botId])?.items ?? []) {
      if (work.dispatchId !== null && listed.has(work.dispatchId)) continue
      agents.push({
        key: agentKey('worker', work.dispatchId ?? work.id),
        botId: cleanId(botId),
        kind: 'worker',
        provider: clean(work.agent ?? 'unknown', LIMIT.other),
        state: workItemState(work.state),
        title: clean(work.title, LIMIT.agentTitle),
        workspace: workspaceName(work.workspace, index),
        since: work.startedAt,
        canFocus: false,
      })
    }
  }
  return agents
}

/** Where an agent or worker is, as Orca's host knows it; never sent to the panel. */
export type AgentPlace = { sourceId: string; terminalId: string | null; path: string | null }

/** What `key` stands for in these reads, for the Navigator (#13); hashes of other ids can be the same. */
export function agentPlaces(raw: RawInput, key: string): AgentPlace[] {
  const index = indexReads(raw)
  const pathOf = (workspace: string | null) => (workspace === null ? null : (index.worktreeById.get(workspace)?.path ?? null))
  const agents = index.worktrees.flatMap((worktree) =>
    worktree.agents.map((a) => ({ sourceId: a.paneKey, terminalId: a.paneKey, path: worktree.path })),
  )
  const listed = (data(raw.workers)?.workers ?? []).map((w) => ({
    sourceId: w.dispatchId,
    terminalId: w.terminal,
    path: pathOf(w.workspace),
  }))
  const listedIds = new Set(listed.map((w) => w.sourceId))
  const unlisted = index.botIds
    .flatMap((botId) => data(raw.work?.[botId])?.items ?? [])
    .filter((work) => work.dispatchId === null || !listedIds.has(work.dispatchId))
    .map((work) => ({ sourceId: work.dispatchId ?? work.id, terminalId: null, path: pathOf(work.workspace) }))
  return [
    ...agents.filter((a) => agentKey('agent', a.sourceId) === key),
    ...[...listed, ...unlisted].filter((w) => agentKey('worker', w.sourceId) === key),
  ]
}

// --- Automations ----------------------------------------------------------------------------

/** Design 6.5: only part of the status values is known, so anything else is `unknown`. */
function lastRunOf(status: string | null): Automation['lastRun'] {
  if (status === null) return 'unknown'
  if (status === 'completed') return 'ok'
  if (status.startsWith('skipped')) return 'skipped'
  if (/fail|error|timeout/i.test(status)) return 'failed'
  return 'unknown'
}

function buildAutomations(raw: RawInput): Automation[] {
  const list = data(raw.automations)
  if (!list) return []
  const usage = new Map(list.items.map((u) => [u.automationId, u.usageSummary]))
  return list.automations.map((a) => {
    const summary = usage.get(a.id) ?? null
    return {
      id: cleanId(a.id),
      name: clean(a.name, LIMIT.other),
      botId: a.bot ? cleanId(a.bot.botId) : null,
      enabled: a.enabled,
      nextRunAt: a.nextRunAt,
      lastRunAt: summary?.lastRunAt ?? a.lastRunAt,
      lastRun: lastRunOf(summary?.lastRunStatus ?? null),
    }
  })
}

// --- Flows ----------------------------------------------------------------------------------

const SESSION_PREFIX = 'orca_session_id:'

/**
 * Design 6.2: a bot's chat session resolves to that bot; other mailboxes keep their kind. A chat
 * id that two bots list says nothing about which bot it is, so it stays unknown.
 */
function partyOf(handle: string, index: Index): Party {
  if (handle.startsWith(SESSION_PREFIX)) {
    const botId = index.botOfChat.get(handle.slice(SESSION_PREFIX.length))
    return botId === undefined || botId === null ? { kind: 'unknown' } : { kind: 'bot', botId: cleanId(botId) }
  }
  if (/^run[_:]/.test(handle)) return { kind: 'run' }
  if (handle.startsWith('structworker:')) return { kind: 'worker' }
  return { kind: 'unknown' }
}

/**
 * The bot ids and the mail-address resolution the Snapshot uses, for the relation evidence (#10),
 * so both read a mailbox the same way.
 */
export function resolveHandles(raw: RawInput): { botIds: string[]; partyOf: (handle: string) => Party } {
  const index = indexReads(raw)
  return { botIds: index.botIds, partyOf: (handle) => partyOf(handle, index) }
}

const FLOW_KINDS: readonly Flow['kind'][] = ['handoff', 'question', 'status', 'worker_done']

/** Item numbers from the payload's own fields (`itemNumber`, `itemNumbers`); the body is never read. */
function itemNumbersOf(payload: string | null): number[] {
  if (payload === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return []
  const fields = parsed as Record<string, unknown>
  const candidates = [fields.itemNumber, ...(Array.isArray(fields.itemNumbers) ? fields.itemNumbers : [])]
  const numbers = candidates.filter((n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0)
  return [...new Set(numbers)].sort((a, b) => a - b)
}

function buildFlows(raw: RawInput, index: Index): Flow[] {
  const messages = data(raw.inbox)?.messages ?? []
  const flows = messages.map((m) => {
    const at = Date.parse(m.created_at)
    return {
      sequence: m.sequence,
      flow: {
        id: cleanId(m.id),
        at: Number.isFinite(at) ? at : 0,
        kind: FLOW_KINDS.find((k) => k === m.type) ?? 'other',
        from: partyOf(m.from_handle, index),
        to: partyOf(m.to_handle, index),
        subject: clean(m.subject, LIMIT.subject),
        firstLine: clean(firstLine(m.body), LIMIT.other),
        itemNumbers: itemNumbersOf(m.payload),
      } satisfies Flow,
    }
  })
  return flows.sort((a, b) => b.flow.at - a.flow.at || b.sequence - a.sequence).map((f) => f.flow)
}

// --- Bots -----------------------------------------------------------------------------------

/** The first code point of the name, upper-cased when it is an ASCII letter. */
function fallbackOf(name: string): string {
  const first = [...name][0] ?? ''
  return /^[A-Za-z]$/.test(first) ? first.toUpperCase() : first
}

function lastSaidOf(chats: RawBotChat[]): string | null {
  const said = chats
    .filter((c) => c.lastSaid !== null && c.lastSaid.trim() !== '')
    .sort((a, b) => (b.lastActivityAt ?? -Infinity) - (a.lastActivityAt ?? -Infinity))[0]
  return said ? clean(firstLine(said.lastSaid ?? ''), LIMIT.other) : null
}

function homePathsOf(index: Index): Map<string, string[]> {
  const paths = new Map<string, string[]>()
  for (const worktree of index.worktrees) {
    const botId = worktree.botHome ? botOfWorktree(worktree, index) : null
    if (botId !== null) paths.set(botId, [...(paths.get(botId) ?? []), worktree.path])
  }
  return paths
}

/** The paths of each bot's home worktrees, by bot id, for the Navigator (#13). */
export const homePaths = (raw: RawInput): Map<string, string[]> => homePathsOf(indexReads(raw))

function buildBots(
  raw: RawInput,
  index: Index,
  items: Item[],
  agents: Agent[],
  homeBotIds?: ReadonlySet<string>,
  avatars?: ReadonlyMap<string, BotAvatarMeta>,
): Bot[] {
  const homeBots = homeBotIds ?? homePathsOf(index)
  return (data(raw.bots)?.bots ?? []).map((bot) => {
    const id = cleanId(bot.id)
    const counts: Record<string, number> = data(raw.items?.[bot.id])?.counts ?? {}
    const chats = data(raw.chats?.[bot.id])?.chats ?? []
    const activity = [
      ...chats.flatMap((c) => c.lastActivityAt ?? []),
      ...items.filter((i) => i.botId === id).map((i) => i.lastActivityAt),
    ]
    const name = clean(bot.name, LIMIT.other)
    const avatar = avatars?.get(bot.id)
    return {
      id,
      name,
      provider: clean(bot.agent ?? 'unknown', LIMIT.other),
      paused: bot.paused,
      specialty: clean(bot.specialty, LIMIT.specialty),
      avatarKey: avatar?.avatarKey ?? null,
      fallback: avatar?.fallback ?? fallbackOf(name),
      home: homeBots.has(bot.id),
      counts: {
        needsYou: counts.needs_you ?? 0,
        inProgress: counts.in_progress ?? 0,
        waiting: counts.waiting ?? 0,
        planned: counts.planned ?? 0,
      },
      working: agents.filter((a) => a.kind === 'agent' && a.botId === id && a.state === 'working').length,
      lastActivityAt: activity.length > 0 ? Math.max(...activity) : null,
      lastSaid: lastSaidOf(chats),
    }
  })
}

// --- Signals and score ----------------------------------------------------------------------

const DEFAULT_STALE_MINUTES = 30

function buildSignals(
  raw: RawInput,
  now: number,
  seen: { items: Item[]; agents: Agent[]; automations: Automation[] },
  staleNeedsYouMinutes: number,
): Signal[] {
  const told = (data(raw.workers)?.workers ?? []).filter((w) => hasFailureAttention(w.attention ?? []))
  return detectSignals({
    ...seen,
    now,
    staleNeedsYouMinutes,
    workerAttentionFailedKeys: new Set(told.map((w) => agentKey('worker', w.dispatchId))),
    workerKey: (dispatchId) => agentKey('worker', dispatchId),
  })
}

/**
 * Running and blocked count workspace agents only: a supervised worker also runs as an agent in
 * a workspace, so counting both would count it twice. Failed counts the signals of workers and
 * automations.
 */
function buildScore(items: Item[], agents: Agent[], signals: Signal[]): Score {
  const byProvider: Record<string, number> = {}
  let working = 0
  let blocked = 0
  for (const a of agents) {
    if (a.kind !== 'agent') continue
    if (a.state === 'working') {
      working++
      byProvider[a.provider] = (byProvider[a.provider] ?? 0) + 1
    } else if (a.state === 'blocked') blocked++
  }
  return {
    working,
    byProvider,
    needsYou: items.filter((i) => i.status === 'needs_you').length,
    blocked,
    failed: signals.filter((s) => s.kind === 'failed-worker' || s.kind === 'failed-automation').length,
  }
}

// --- Sources --------------------------------------------------------------------------------

function cleanError(error: SourceRead<unknown>['error']): SourceStatus['error'] {
  return error === null ? null : { code: clean(error.code, LIMIT.other), message: clean(error.message, LIMIT.other) }
}

function sourceStatus(source: SourceKind, read: SourceRead<unknown> | null | undefined): SourceStatus {
  if (!read) return { source, ok: false, lastOkAt: null, error: null }
  return { source, ok: read.data !== null && read.error === null, lastOkAt: read.lastOkAt, error: cleanError(read.error) }
}

/**
 * One status for a read done per bot (or per item): `coverage` counts the keys with data, the
 * first failure in key order is the error, and `lastOkAt` is the oldest good read.
 */
function perKeyStatus(source: SourceKind, reads: SourceReads<unknown> | null | undefined, keys: string[]): SourceStatus {
  const entries = keys.map((k) => reads?.[k] ?? null)
  const done = entries.filter((e) => e?.data != null).length
  const failing = entries.find((e) => e?.error != null)
  const okTimes = entries.flatMap((e) => e?.lastOkAt ?? [])
  return {
    source,
    ok: reads != null && done === keys.length && failing === undefined,
    lastOkAt: okTimes.length > 0 ? Math.min(...okTimes) : null,
    error: cleanError(failing?.error ?? null),
    coverage: { done, total: keys.length },
  }
}

function buildSources(raw: RawInput, index: Index, items: Item[]): SourceStatus[] {
  const needsYouNumbers = items.filter((i) => i.status === 'needs_you').map((i) => String(i.number))
  return [
    sourceStatus('bots', raw.bots),
    perKeyStatus('items', raw.items, index.botIds),
    perKeyStatus('itemDetails', raw.itemDetails, needsYouNumbers),
    perKeyStatus('work', raw.work, index.botIds),
    perKeyStatus('chats', raw.chats, index.botIds),
    sourceStatus('worktrees', raw.worktrees),
    sourceStatus('automations', raw.automations),
    sourceStatus('inbox', raw.inbox),
    sourceStatus('workers', raw.workers),
  ]
}

// --- Size -----------------------------------------------------------------------------------

/** Design 5.1: the Snapshot's UTF-8 JSON is cut down to this (the panel response limit is 1 MiB). */
export const MAX_SNAPSHOT_BYTES = 800 * 1024

const utf8Length = (text: string): number => new TextEncoder().encode(text).length

type Cuttable = 'items' | 'flows' | 'agents' | 'automations' | 'signals'

/**
 * Drops `snapshot[key]` entries in `order` (indices) until the JSON fits. An entry's share of the
 * JSON is its own text plus one comma (none for the last one left), and the flag going from
 * `false` to `true` saves one byte, so `size` stays exact without serializing again. Signals have no flag.
 */
function cut(snapshot: Snapshot, size: number, key: Cuttable, order: number[]): { snapshot: Snapshot; size: number } {
  const list: readonly unknown[] = snapshot[key]
  const dropped = new Set<number>()
  let left = list.length
  let flagged = key === 'signals' || snapshot.truncated[key]
  for (const i of order) {
    if (size <= MAX_SNAPSHOT_BYTES) break
    size -= utf8Length(JSON.stringify(list[i])) + (left > 1 ? 1 : 0)
    left--
    dropped.add(i)
    if (!flagged) {
      size -= 1
      flagged = true
    }
  }
  if (dropped.size === 0) return { snapshot, size }
  const kept = list.filter((_, i) => !dropped.has(i))
  const truncated = key === 'signals' ? snapshot.truncated : { ...snapshot.truncated, [key]: true }
  return { snapshot: { ...snapshot, [key]: kept, truncated } as Snapshot, size }
}

/** Indices of `list` in the order to drop them: `compare` first, then position. */
function dropOrder<T>(list: readonly T[], compare: (a: T, b: T) => number, keep: (x: T) => boolean = () => false): number[] {
  return [...list.keys()].filter((i) => !keep(list[i])).sort((a, b) => compare(list[a], list[b]) || a - b)
}

function keepLinks(item: Item, keep: (uid: string) => boolean): Item {
  const { relatedConfidence, ...rest } = item
  if (relatedConfidence === undefined) return item
  const related = item.related.filter(keep)
  if (related.length === 0) return { ...rest, related }
  return { ...rest, related, relatedConfidence: Object.fromEntries(related.map((uid) => [uid, relatedConfidence[uid]])) }
}

const CUT_FIRST: readonly CorrelationConfidence[] = ['low', 'medium', 'high']

/**
 * Drops links until the JSON fits: the least sure first, then those of the item with the oldest
 * activity. A link goes from both of its items, and from every row of an item that two bots list. Its
 * share of a row's JSON is its uid in `related` and its entry in `relatedConfidence`, each with a comma,
 * or with that whole key when it is the row's last; so `size` stays exact without serializing again.
 */
function dropLinks(snapshot: Snapshot, size: number): { snapshot: Snapshot; size: number } {
  const byUid = new Map(snapshot.items.map((i) => [i.uid, i]))
  const rowsOf = new Map<string, number>()
  for (const { uid } of snapshot.items) rowsOf.set(uid, (rowsOf.get(uid) ?? 0) + 1)
  const uidLength = new Map(snapshot.items.map(({ uid }) => [uid, utf8Length(JSON.stringify(uid))]))
  const links = [...byUid.values()]
    .flatMap((a) => Object.entries(a.relatedConfidence ?? {}).flatMap(([uid, confidence]) => {
      const b = byUid.get(uid)
      return b === undefined || a.uid > uid ? [] : [{ a, b, confidence, at: Math.min(a.lastActivityAt, b.lastActivityAt) }]
    }))
    .sort((x, y) => CUT_FIRST.indexOf(x.confidence) - CUT_FIRST.indexOf(y.confidence) || x.at - y.at)
  const dropped = new Map<string, Set<string>>()
  for (const { a, b, confidence } of links) {
    if (size <= MAX_SNAPSHOT_BYTES) break
    for (const [item, uid] of [[a, b.uid], [b, a.uid]] as const) {
      const gone = dropped.get(item.uid) ?? new Set()
      dropped.set(item.uid, gone)
      const around = item.related.length - gone.size > 1 ? ',,' : ',"relatedConfidence":{}'
      size -= rowsOf.get(item.uid)! * (2 * uidLength.get(uid)! + `:"${confidence}"${around}`.length)
      gone.add(uid)
    }
  }
  if (dropped.size === 0) return { snapshot, size }
  return { snapshot: { ...snapshot, items: snapshot.items.map((i) => keepLinks(i, (uid) => !dropped.get(i.uid)?.has(uid))) }, size }
}

/** An item that was cut has no chip on those that are left. */
function withoutLostLinks(snapshot: Snapshot): Snapshot {
  const uids = new Set(snapshot.items.map((i) => i.uid))
  return { ...snapshot, items: snapshot.items.map((i) => keepLinks(i, (uid) => uids.has(uid))) }
}

/** The length a needs-you question is cut to when nothing else is left to drop. */
const SHORT_QUESTION = 400

/**
 * Cuts needs-you questions longer than `SHORT_QUESTION` to that length, oldest item first, until
 * the JSON fits. The item, its gist and its choices stay; the panel reads the whole question from
 * the item's history. A question's share of the JSON is its own string, and the flag going from
 * `false` to `true` saves one byte, so `size` stays exact without serializing again.
 */
function shortenQuestions(snapshot: Snapshot, size: number): { snapshot: Snapshot; size: number } {
  const order = dropOrder(snapshot.items, (a, b) => a.lastActivityAt - b.lastActivityAt,
    (i) => i.question === null || [...i.question.text].length <= SHORT_QUESTION)
  const items = [...snapshot.items]
  let flagged = snapshot.truncated.questions
  for (const i of order) {
    if (size <= MAX_SNAPSHOT_BYTES) break
    const item = items[i]
    const question = item.question!
    const text = truncate(question.text, SHORT_QUESTION)
    size -= utf8Length(JSON.stringify(question.text)) - utf8Length(JSON.stringify(text))
    items[i] = { ...item, question: { ...question, text } }
    if (!flagged) {
      size -= 1
      flagged = true
    }
  }
  if (flagged === snapshot.truncated.questions) return { snapshot, size }
  return { snapshot: { ...snapshot, items, truncated: { ...snapshot.truncated, questions: true } }, size }
}

/**
 * Design 5.1: over the limit, drop links between items first, so that nothing else goes that would
 * stay without them. Then drop the oldest flows, then agents (idle before working, oldest
 * first), then automations (turned off before on, oldest last run first), then items that do not
 * need you (oldest first). Needs-you items are never dropped: when only they are left, their
 * questions are cut to 400 code points, oldest first. Last go the oldest signals, all but those of
 * stale needs-you items. Bots are never dropped. A snapshot whose bots and needs-you items, with
 * their signals, alone are still too big is returned as it is, over the limit.
 */
function fitToSize(snapshot: Snapshot): Snapshot {
  let state = { snapshot, size: utf8Length(JSON.stringify(snapshot)) }
  if (state.size <= MAX_SNAPSHOT_BYTES) return snapshot
  const since = (a: Agent) => a.since ?? -Infinity
  const lastRun = (a: Automation) => a.lastRunAt ?? -Infinity
  state = dropLinks(state.snapshot, state.size)
  state = cut(state.snapshot, state.size, 'flows', [...state.snapshot.flows.keys()].reverse())
  state = cut(state.snapshot, state.size, 'agents', dropOrder(state.snapshot.agents, (a, b) =>
    Number(a.state === 'working') - Number(b.state === 'working') || since(a) - since(b)))
  state = cut(state.snapshot, state.size, 'automations', dropOrder(state.snapshot.automations, (a, b) =>
    Number(a.enabled) - Number(b.enabled) || lastRun(a) - lastRun(b)))
  state = cut(state.snapshot, state.size, 'items', dropOrder(state.snapshot.items, (a, b) =>
    a.lastActivityAt - b.lastActivityAt, (i) => i.status === 'needs_you'))
  if (state.snapshot.truncated.items) state.snapshot = withoutLostLinks(state.snapshot)
  state = shortenQuestions(state.snapshot, state.size)
  state = cut(state.snapshot, state.size, 'signals', dropOrder(state.snapshot.signals, (a, b) =>
    a.since - b.since, (s) => s.kind === 'stale-needs-you'))
  return state.snapshot
}

// --- Revision -------------------------------------------------------------------------------

/** JSON with every object's keys sorted, so key order never makes two contents differ. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const signalKey = (s: Signal): string => JSON.stringify([s.kind, s.automationId ?? null, s.agentKey ?? null])

/** The signals that have no time of their own, so that their `since` is the build time. */
function untimedSignals(signals: readonly Signal[], agents: readonly Agent[], automations: readonly Automation[]): Signal[] {
  const agentKeys = new Set<string | undefined>(agents.filter((a) => a.since === null).map((a) => a.key))
  const automationIds = new Set<string | undefined>(automations.filter((a) => a.lastRunAt === null).map((a) => a.id))
  return signals.filter((s) => agentKeys.has(s.agentKey) || automationIds.has(s.automationId))
}

/** The keys of each built Snapshot's untimed signals: the Snapshot itself does not tell them from real ones of the build time. */
const untimedKeysOf = new WeakMap<Snapshot, ReadonlySet<string>>()

/**
 * What `rev` compares: all but `rev`, `builtAt`, the read time of sources that are ok, and the time
 * of a signal that has none of its own and so is of now, with its place among the others. A failing
 * source's last good read time stays in, since the panel shows how long it has failed.
 */
function contentOf(snapshot: Snapshot, untimedKeys: ReadonlySet<string>): string {
  const { rev: _rev, builtAt, ...content } = snapshot
  const isUntimed = (s: Signal) => s.since === builtAt && untimedKeys.has(signalKey(s))
  return canonical({
    ...content,
    sources: content.sources.map((s) => (s.ok ? { ...s, lastOkAt: null } : s)),
    signals: content.signals.map((s) => canonical(isUntimed(s) ? { ...s, since: null } : s)).sort(),
  })
}

// --- Last sweep -----------------------------------------------------------------------------

/**
 * The second guard on paths, written apart from `PATH_OR_URL` so that a fault there is not
 * repeated here: an http(s) URL ends at a space, a quote, `)`, `]`, `<`, `>` or a backslash, and in
 * what is left any `file:` URL or local path (`FILE_URL`, `BARE_PATH`, cut by `pathLength`) is
 * hidden.
 */
const SWEEP = new RegExp(String.raw`(https?://[^\s"'${'`'})\]<>\\]*)|${FILE_URL}|${BARE_PATH}`, 'gi')

const sweepText = (text: string): string => text.replace(SWEEP, (match, url: string | undefined) => url ?? hidePath(match))

/**
 * Every string in the built Snapshot, keys too, once more (design 11, 12.4). Each text was already cleaned on
 * its way in, so this finds nothing unless that cleaning missed a path; then the path still does
 * not reach the panel. Hiding only shortens text, so the size limit still holds.
 */
function sweep<T>(value: T): T {
  if (typeof value === 'string') return sweepText(value) as T
  if (Array.isArray(value)) return value.map(sweep) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [sweepText(k), sweep(v)])) as T
  }
  return value
}

// --- Build ----------------------------------------------------------------------------------

/**
 * The panel's Snapshot from the latest reads. `relations` comes from the relation inference
 * (#10) and is passed through; `prev` is the last Snapshot, so `rev` only moves on new content.
 * `homeBotIds` are the bots with a home to open (#13); left out, those with a home worktree.
 * `avatars` are the bots' pictures by key, never the pictures (#16); left out, every bot shows a letter.
 * `correlateItems` links the items of one job (#19) and changes nothing else; left out, none are linked.
 */
export function build(
  raw: RawInput,
  relations: Relations | null,
  now: number,
  prev: Snapshot | null,
  homeBotIds?: ReadonlySet<string>,
  avatars?: ReadonlyMap<string, BotAvatarMeta>,
  options?: { staleNeedsYouMinutes?: number; correlateItems?: boolean },
): Snapshot {
  const index = indexReads(raw)
  const { items, rawTitles } = buildItems(raw, index)
  const agents = buildAgents(raw, index)
  const automations = buildAutomations(raw)
  const bots = buildBots(raw, index, items, agents, homeBotIds, avatars)
  const signals = buildSignals(raw, now, { items, agents, automations }, options?.staleNeedsYouMinutes ?? DEFAULT_STALE_MINUTES)
  const botIds = new Set(bots.map((b) => b.id))
  const edges = (relations?.edges ?? [])
    .filter((e) => botIds.has(e.from) && botIds.has(e.to))
    .map((e) => ({ from: e.from, to: e.to, kind: e.kind, score: e.score, mutual: e.mutual, primary: e.primary, lastAt: e.lastAt }))

  const flows = buildFlows(raw, index)

  const full: Snapshot = {
    rev: prev === null ? 1 : prev.rev,
    builtAt: now,
    sources: buildSources(raw, index, items),
    bots,
    items: options?.correlateItems === true ? withRelated(items, flows, rawTitles) : items,
    agents,
    automations,
    flows,
    graph: { edges, structure: relations?.structure ?? 'flat' },
    signals,
    score: buildScore(items, agents, signals),
    truncated: { items: false, flows: false, agents: false, automations: false, questions: false },
  }
  // Compared at prev's rev first: the same content keeps it. Only new content takes prev.rev + 1,
  // and is fitted again with it, since one more digit can need one more cut.
  const same = sweep(fitToSize(full))
  const untimedKeys = new Set(sweep(untimedSignals(signals, agents, automations)).map(signalKey))
  // A prev that was not built here, as a copy is, is taken to have the untimed signals of now.
  const isSame = prev === null || contentOf(same, untimedKeys) === contentOf(prev, untimedKeysOf.get(prev) ?? untimedKeys)
  const next = isSame ? same : sweep(fitToSize({ ...full, rev: prev.rev + 1 }))
  untimedKeysOf.set(next, untimedKeys)
  return next
}
