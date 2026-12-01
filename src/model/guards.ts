// Loose parsers for Orca CLI JSON outputs (docs/design.md 11, 12.1).
// Unknown fields are dropped; malformed list records are skipped and counted in `dropped`.
// Only missing or mistyped required fields fail a record (or the whole parse for top-level / item detail).

export type ParseOk<T> = { ok: true; value: T; dropped: number }
export type ParseFail = { ok: false; reason: string }
export type ParseResult<T> = ParseOk<T> | ParseFail

export type RawBot = {
  id: string
  name: string
  agent: string | null
  paused: boolean
  specialty: string
  chats: { count: number | null; home: boolean | null } | null
}

export type RawBotList = {
  bots: RawBot[]
}

export type RawItemChat = {
  id: string
  kind: string | null
  title: string
}

export type RawItemLink = {
  kind: string
  ref: string
  state: string | null
  title: string | null
  active: boolean | null
}

export type RawDecisionReply = {
  label: string
  recommended: boolean
}

export type RawItemDecision = {
  question: string
  replies: RawDecisionReply[]
  multi: boolean
}

export type RawItemQuestion = {
  eventId: string
  text: string
  gist: string
  decisions: RawItemDecision[]
}

export type RawItemWait = {
  note: string
}

export type RawItemOwner = {
  botId: string
  name: string | null
}

export type RawItem = {
  uid: string
  number: number
  status: string
  title: string
  owner: RawItemOwner | null
  chat: RawItemChat | null
  madeBy: RawItemOwner | null
  question: RawItemQuestion | null
  wait: RawItemWait | null
  links: RawItemLink[]
  createdAt: number | null
  lastActivityAt: number | null
  updatedAt: number | null
}

export type RawBotItemList = {
  botId: string
  botName: string | null
  counts: Record<string, number>
  items: RawItem[]
}

export type RawAskOption = {
  label: string
  detail: string | null
}

export type RawAskQuestion = {
  prompt: string
  options: RawAskOption[]
  recommended: number | null
  multi: boolean
}

export type RawItemEventAsk = {
  context: string
  questions: RawAskQuestion[]
}

export type RawItemEventActor = {
  kind: string
  botId: string | null
  chatId: string | null
}

export type RawItemEventData = {
  text: string | null
  note: string | null
  status: string | null
  from: string | null
  to: string | null
  answers: string | null
  ask: RawItemEventAsk | null
}

export type RawItemEvent = {
  id: string
  kind: string
  at: number
  actor: RawItemEventActor | null
  data: RawItemEventData | null
}

export type RawBotItemShow = {
  item: RawItem
  events: RawItemEvent[]
  nextCursor: string | null
}

export type RawWorkItem = {
  id: string
  dispatchId: string | null
  agent: string | null
  state: string
  idle: boolean | null
  title: string
  workspace: string | null
  startedAt: number | null
  source: { source: string; title: string } | null
}

export type RawWorkWorkspace = {
  id: string
  name: string
  agent: string | null
}

export type RawBotWorkList = {
  botName: string | null
  items: RawWorkItem[]
  workspaces: RawWorkWorkspace[]
}

export type RawBotChat = {
  id: string
  home: boolean
  closed: boolean
  self: boolean
  title: string | null
  lastActivityAt: number | null
  lastAsked: string | null
  lastSaid: string | null
}

export type RawBotChats = {
  bot: string | null
  chats: RawBotChat[]
}

export type RawWorktreeAgent = {
  paneKey: string
  orcaSessionId: string | null
  address: string | null
  agentType: string | null
  state: string
  stateStartedAt: number | null
  updatedAt: number | null
  displayName: string | null
  conversationName: string | null
  taskTitle: string | null
  interrupted: boolean
  hasLivePty: boolean | null
  mainAgent: { state: string; outcome: string | null; stateStartedAt: number | null } | null
}

export type RawWorktree = {
  worktreeId: string
  displayName: string
  path: string
  branch: string
  status: string | null
  bot: string | null
  botHome: boolean
  lastActivityAt: number | null
  isArchived: boolean
  agents: RawWorktreeAgent[]
}

export type RawWorktreePs = {
  totalCount: number | null
  truncated: boolean
  worktrees: RawWorktree[]
}

export type RawAutomation = {
  id: string
  name: string
  enabled: boolean
  bot: { botId: string } | null
  nextRunAt: number | null
  lastRunAt: number | null
}

export type RawAutomationUsage = {
  automationId: string
  usageSummary: {
    lastRunAt: number | null
    lastRunStatus: string | null
  } | null
}

export type RawAutomationsList = {
  automations: RawAutomation[]
  items: RawAutomationUsage[]
}

export type RawInboxMessage = {
  id: string
  sequence: number
  type: string
  from_handle: string
  to_handle: string
  created_at: string
  subject: string
  body: string
  payload: string | null
  thread_id: string | null
  priority: string | null
  run_id: string | null
}

export type RawOrchestrationInbox = {
  count: number | null
  messages: RawInboxMessage[]
}

export type RawWorker = {
  dispatchId: string
  taskId: string | null
  agent: string | null
  state: string
  liveness: string | null
  outcome: string | null
  workspace: string | null
  terminal: string | null
  terminalState: string | null
  host: string | null
}

export type RawOrchestrationWorkerList = {
  workers: RawWorker[]
}

// --- Primitive helpers ---------------------------------------------------------------------

type Rec = Record<string, unknown>

const isRecord = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const optString = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const optNonEmpty = (v: unknown): string | null => (nonEmpty(v) ? v : null)
const strOrEmpty = (v: unknown): string => (typeof v === 'string' ? v : '')
const optBool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
const boolOrFalse = (v: unknown): boolean => v === true
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
const optInt = (v: unknown): number | null => (isInt(v) ? v : null)

const fail = (reason: string): ParseFail => ({ ok: false, reason })

function unwrapResult(input: unknown): { ok: true; result: Rec } | ParseFail {
  if (!isRecord(input)) return fail('root is not an object')
  if (input.ok !== true) return fail('response ok is not true')
  if (!isRecord(input.result)) return fail('result is not an object')
  return { ok: true, result: input.result }
}

function parseList<T>(raw: unknown, parseOne: (entry: unknown) => T | null): { items: T[]; dropped: number } {
  if (!Array.isArray(raw)) return { items: [], dropped: 0 }
  const items: T[] = []
  let dropped = 0
  for (const entry of raw) {
    const parsed = parseOne(entry)
    if (parsed === null) dropped++
    else items.push(parsed)
  }
  return { items, dropped }
}

// --- Shared record parsers -----------------------------------------------------------------

function parseOwner(raw: unknown): RawItemOwner | null {
  if (!isRecord(raw) || !nonEmpty(raw.botId)) return null
  return { botId: raw.botId, name: optNonEmpty(raw.name) }
}

function parseItemChat(raw: unknown): RawItemChat | null {
  if (!isRecord(raw) || !nonEmpty(raw.id)) return null
  return { id: raw.id, kind: optNonEmpty(raw.kind), title: strOrEmpty(raw.title) }
}

function parseItemLink(raw: unknown): RawItemLink | null {
  if (!isRecord(raw) || !nonEmpty(raw.kind) || !nonEmpty(raw.ref)) return null
  return {
    kind: raw.kind,
    ref: raw.ref,
    state: optNonEmpty(raw.state),
    title: optString(raw.title),
    active: optBool(raw.active),
  }
}

function parseDecisionReply(raw: unknown): RawDecisionReply | null {
  if (!isRecord(raw) || !nonEmpty(raw.label)) return null
  return { label: raw.label, recommended: boolOrFalse(raw.recommended) }
}

function parseItemDecision(raw: unknown): RawItemDecision | null {
  if (!isRecord(raw) || !nonEmpty(raw.question)) return null
  const replies = parseList(raw.replies, parseDecisionReply).items
  return { question: raw.question, replies, multi: boolOrFalse(raw.multi) }
}

function parseItemQuestion(raw: unknown): RawItemQuestion | null {
  if (!isRecord(raw) || !nonEmpty(raw.eventId) || typeof raw.text !== 'string') return null
  const decisions = parseList(raw.decisions, parseItemDecision).items
  return {
    eventId: raw.eventId,
    text: raw.text,
    gist: strOrEmpty(raw.gist),
    decisions,
  }
}

function parseItemWait(raw: unknown): RawItemWait | null {
  if (!isRecord(raw) || !nonEmpty(raw.note)) return null
  return { note: raw.note }
}

function parseRawItem(raw: unknown): RawItem | null {
  if (!isRecord(raw)) return null
  if (!nonEmpty(raw.uid) || !isInt(raw.number) || raw.number <= 0) return null
  if (!nonEmpty(raw.status) || typeof raw.title !== 'string') return null
  return {
    uid: raw.uid,
    number: raw.number,
    status: raw.status,
    title: raw.title,
    owner: parseOwner(raw.owner),
    chat: parseItemChat(raw.chat),
    madeBy: parseOwner(raw.madeBy),
    question: parseItemQuestion(raw.question),
    wait: parseItemWait(raw.wait),
    links: parseList(raw.links, parseItemLink).items,
    createdAt: optInt(raw.createdAt),
    lastActivityAt: optInt(raw.lastActivityAt),
    updatedAt: optInt(raw.updatedAt),
  }
}

function parseAskOption(raw: unknown): RawAskOption | null {
  if (!isRecord(raw) || !nonEmpty(raw.label)) return null
  return { label: raw.label, detail: optString(raw.detail) }
}

function parseAskQuestion(raw: unknown): RawAskQuestion | null {
  if (!isRecord(raw) || !nonEmpty(raw.prompt)) return null
  const options = parseList(raw.options, parseAskOption).items
  const recommended = isInt(raw.recommended) && raw.recommended >= 0 ? raw.recommended : null
  return { prompt: raw.prompt, options, recommended, multi: boolOrFalse(raw.multi) }
}

function parseEventAsk(raw: unknown): RawItemEventAsk | null {
  if (!isRecord(raw) || typeof raw.context !== 'string') return null
  const questions = parseList(raw.questions, parseAskQuestion).items
  return { context: raw.context, questions }
}

function parseItemEvent(raw: unknown): RawItemEvent | null {
  if (!isRecord(raw) || !nonEmpty(raw.id) || !nonEmpty(raw.kind) || !isInt(raw.at)) return null
  const actor =
    isRecord(raw.actor) && nonEmpty(raw.actor.kind)
      ? {
          kind: raw.actor.kind,
          botId: optNonEmpty(raw.actor.botId),
          chatId: optNonEmpty(raw.actor.chatId),
        }
      : null
  const data = isRecord(raw.data)
    ? {
        text: optString(raw.data.text),
        note: optString(raw.data.note),
        status: optNonEmpty(raw.data.status),
        from: optNonEmpty(raw.data.from),
        to: optNonEmpty(raw.data.to),
        answers: optString(raw.data.answers),
        ask: parseEventAsk(raw.data.ask),
      }
    : null
  return { id: raw.id, kind: raw.kind, at: raw.at, actor, data }
}

function parseCounts(raw: unknown): Record<string, number> {
  const counts: Record<string, number> = {}
  if (!isRecord(raw)) return counts
  for (const [k, v] of Object.entries(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    if (isInt(v) && v >= 0) counts[k] = v
  }
  return counts
}

// --- Command parsers (9 read-only CLI commands) --------------------------------------------

export function parseBotList(input: unknown): ParseResult<RawBotList> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!Array.isArray(env.result.bots)) return fail('result.bots is not an array')

  const { items: bots, dropped } = parseList<RawBot>(env.result.bots, (raw) => {
    if (!isRecord(raw) || !nonEmpty(raw.id) || !nonEmpty(raw.name)) return null
    const chats = isRecord(raw.chats)
      ? { count: optInt(raw.chats.count), home: optBool(raw.chats.home) }
      : null
    return {
      id: raw.id,
      name: raw.name,
      agent: optNonEmpty(raw.agent),
      paused: boolOrFalse(raw.paused),
      specialty: strOrEmpty(raw.specialty),
      chats,
    }
  })
  return { ok: true, value: { bots }, dropped }
}

export function parseBotItemList(input: unknown): ParseResult<RawBotItemList> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!nonEmpty(env.result.botId)) return fail('result.botId is missing')
  if (!Array.isArray(env.result.items)) return fail('result.items is not an array')

  const { items, dropped } = parseList(env.result.items, parseRawItem)
  return {
    ok: true,
    value: {
      botId: env.result.botId,
      botName: optNonEmpty(env.result.botName),
      counts: parseCounts(env.result.counts),
      items,
    },
    dropped,
  }
}

export function parseBotItemShow(input: unknown): ParseResult<RawBotItemShow> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  const item = parseRawItem(env.result.item)
  if (!item) return fail('result.item is missing or invalid')
  if (!Array.isArray(env.result.events)) return fail('result.events is not an array')

  const { items: events, dropped } = parseList(env.result.events, parseItemEvent)
  return {
    ok: true,
    value: {
      item,
      events,
      nextCursor: optNonEmpty(env.result.nextCursor),
    },
    dropped,
  }
}

export function parseBotWorkList(input: unknown): ParseResult<RawBotWorkList> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!Array.isArray(env.result.items)) return fail('result.items is not an array')

  const workItems = parseList<RawWorkItem>(env.result.items, (raw) => {
    if (!isRecord(raw) || !nonEmpty(raw.id) || !nonEmpty(raw.state)) return null
    const source =
      isRecord(raw.source) && nonEmpty(raw.source.source)
        ? { source: raw.source.source, title: strOrEmpty(raw.source.title) }
        : null
    return {
      id: raw.id,
      dispatchId: optNonEmpty(raw.dispatchId),
      agent: optNonEmpty(raw.agent),
      state: raw.state,
      idle: optBool(raw.idle),
      title: strOrEmpty(raw.title),
      workspace: optNonEmpty(raw.workspace),
      startedAt: optInt(raw.startedAt),
      source,
    }
  })

  const workspaces = parseList<RawWorkWorkspace>(env.result.workspaces, (raw) => {
    if (!isRecord(raw) || !nonEmpty(raw.id) || !nonEmpty(raw.name)) return null
    return { id: raw.id, name: raw.name, agent: optNonEmpty(raw.agent) }
  })

  return {
    ok: true,
    value: {
      botName: optNonEmpty(env.result.botName),
      items: workItems.items,
      workspaces: workspaces.items,
    },
    dropped: workItems.dropped + workspaces.dropped,
  }
}

export function parseBotChats(input: unknown): ParseResult<RawBotChats> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!Array.isArray(env.result.chats)) return fail('result.chats is not an array')

  const { items: chats, dropped } = parseList<RawBotChat>(env.result.chats, (raw) => {
    if (!isRecord(raw) || !nonEmpty(raw.id)) return null
    return {
      id: raw.id,
      home: boolOrFalse(raw.home),
      closed: boolOrFalse(raw.closed),
      self: boolOrFalse(raw.self),
      title: optString(raw.title),
      lastActivityAt: optInt(raw.lastActivityAt),
      lastAsked: optString(raw.lastAsked),
      lastSaid: optString(raw.lastSaid),
    }
  })

  return {
    ok: true,
    value: { bot: optNonEmpty(env.result.bot), chats },
    dropped,
  }
}

export function parseWorktreePs(input: unknown): ParseResult<RawWorktreePs> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!Array.isArray(env.result.worktrees)) return fail('result.worktrees is not an array')

  let dropped = 0
  const worktrees: RawWorktree[] = []
  for (const raw of env.result.worktrees) {
    if (!isRecord(raw) || !nonEmpty(raw.worktreeId) || typeof raw.path !== 'string') {
      dropped++
      continue
    }
    const agents = parseList<RawWorktreeAgent>(raw.agents, (a) => {
      if (!isRecord(a) || !nonEmpty(a.paneKey) || !nonEmpty(a.state)) return null
      const mainAgent =
        isRecord(a.mainAgent) && nonEmpty(a.mainAgent.state)
          ? {
              state: a.mainAgent.state,
              outcome: optNonEmpty(a.mainAgent.outcome),
              stateStartedAt: optInt(a.mainAgent.stateStartedAt),
            }
          : null
      return {
        paneKey: a.paneKey,
        orcaSessionId: optNonEmpty(a.orcaSessionId),
        address: optNonEmpty(a.address),
        agentType: optNonEmpty(a.agentType),
        state: a.state,
        stateStartedAt: optInt(a.stateStartedAt),
        updatedAt: optInt(a.updatedAt),
        displayName: optString(a.displayName),
        conversationName: optString(a.conversationName),
        taskTitle: optString(a.taskTitle),
        interrupted: boolOrFalse(a.interrupted),
        hasLivePty: optBool(a.hasLivePty),
        mainAgent,
      }
    })
    dropped += agents.dropped
    worktrees.push({
      worktreeId: raw.worktreeId,
      displayName: strOrEmpty(raw.displayName),
      path: raw.path,
      branch: strOrEmpty(raw.branch),
      status: optNonEmpty(raw.status),
      bot: optNonEmpty(raw.bot),
      botHome: boolOrFalse(raw.botHome),
      lastActivityAt: optInt(raw.lastActivityAt),
      isArchived: boolOrFalse(raw.isArchived),
      agents: agents.items,
    })
  }

  return {
    ok: true,
    value: {
      totalCount: optInt(env.result.totalCount),
      truncated: boolOrFalse(env.result.truncated),
      worktrees,
    },
    dropped,
  }
}

export function parseAutomationsList(input: unknown): ParseResult<RawAutomationsList> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!Array.isArray(env.result.automations)) return fail('result.automations is not an array')

  const automations = parseList<RawAutomation>(env.result.automations, (raw) => {
    if (!isRecord(raw) || !nonEmpty(raw.id) || !nonEmpty(raw.name)) return null
    const bot = isRecord(raw.bot) && nonEmpty(raw.bot.botId) ? { botId: raw.bot.botId } : null
    return {
      id: raw.id,
      name: raw.name,
      enabled: boolOrFalse(raw.enabled),
      bot,
      nextRunAt: optInt(raw.nextRunAt),
      lastRunAt: optInt(raw.lastRunAt),
    }
  })

  const usageItems = parseList<RawAutomationUsage>(env.result.items, (raw) => {
    if (!isRecord(raw) || !nonEmpty(raw.automationId)) return null
    const usageSummary = isRecord(raw.usageSummary)
      ? {
          lastRunAt: optInt(raw.usageSummary.lastRunAt),
          lastRunStatus: optNonEmpty(raw.usageSummary.lastRunStatus),
        }
      : null
    return { automationId: raw.automationId, usageSummary }
  })

  return {
    ok: true,
    value: { automations: automations.items, items: usageItems.items },
    dropped: automations.dropped + usageItems.dropped,
  }
}

export function parseOrchestrationInbox(input: unknown): ParseResult<RawOrchestrationInbox> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!Array.isArray(env.result.messages)) return fail('result.messages is not an array')

  const { items: messages, dropped } = parseList<RawInboxMessage>(env.result.messages, (raw) => {
    if (
      !isRecord(raw) ||
      !nonEmpty(raw.id) ||
      !isInt(raw.sequence) ||
      raw.sequence < 0 ||
      !nonEmpty(raw.type) ||
      !nonEmpty(raw.from_handle) ||
      !nonEmpty(raw.to_handle) ||
      !nonEmpty(raw.created_at)
    ) {
      return null
    }
    return {
      id: raw.id,
      sequence: raw.sequence,
      type: raw.type,
      from_handle: raw.from_handle,
      to_handle: raw.to_handle,
      created_at: raw.created_at,
      subject: strOrEmpty(raw.subject),
      body: strOrEmpty(raw.body),
      payload: optString(raw.payload),
      thread_id: optNonEmpty(raw.thread_id),
      priority: optNonEmpty(raw.priority),
      run_id: optNonEmpty(raw.run_id),
    }
  })

  return {
    ok: true,
    value: { count: optInt(env.result.count), messages },
    dropped,
  }
}

export function parseOrchestrationWorkerList(input: unknown): ParseResult<RawOrchestrationWorkerList> {
  const env = unwrapResult(input)
  if (!env.ok) return env
  if (!Array.isArray(env.result.workers)) return fail('result.workers is not an array')

  const { items: workers, dropped } = parseList<RawWorker>(env.result.workers, (raw) => {
    if (!isRecord(raw) || !nonEmpty(raw.dispatchId) || !nonEmpty(raw.state)) return null
    return {
      dispatchId: raw.dispatchId,
      taskId: optNonEmpty(raw.taskId),
      agent: optNonEmpty(raw.agent),
      state: raw.state,
      liveness: optNonEmpty(raw.liveness),
      outcome: optNonEmpty(raw.outcome),
      workspace: optNonEmpty(raw.workspace),
      terminal: optNonEmpty(raw.terminal),
      terminalState: optNonEmpty(raw.terminalState),
      host: optNonEmpty(raw.host),
    }
  })

  return {
    ok: true,
    value: { workers },
    dropped,
  }
}
