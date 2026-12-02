// Shapes the worker sends to the panel (docs/design.md 5.1). The panel and the worker both import
// this file, so it holds types only. CLI output never reaches the panel; `Snapshot` is all it gets.

/** The nine read-only CLI reads (docs/design.md 12.1), one name each. */
export type SourceKind =
  | 'bots' // bot list
  | 'items' // bot item list, per bot
  | 'itemDetails' // bot item show, per item
  | 'work' // bot work list, per bot
  | 'chats' // bot chats, per bot
  | 'worktrees' // worktree ps
  | 'automations' // automations list
  | 'inbox' // orchestration inbox
  | 'workers' // orchestration worker-list

export type Snapshot = {
  rev: number // goes up only when the content changes
  builtAt: number // epoch ms
  sources: SourceStatus[] // what was read when, and what failed
  bots: Bot[]
  items: Item[] // open items only (needs_you, in_progress, waiting, planned)
  agents: Agent[] // agents in workspaces, and supervised workers
  automations: Automation[]
  flows: Flow[] // recent mail, newest first
  graph: { edges: Edge[]; structure: Structure } // inferred relations
  signals: Signal[] // stale or unusual states
  score: Score
  // what was cut to fit 800 KiB; `questions`: some needs-you questions were cut to 400 characters
  truncated: { items: boolean; flows: boolean; agents: boolean; automations: boolean; questions: boolean }
}

export type Bot = {
  id: string // UUID
  name: string
  provider: string // 'claude' | 'codex' | ...
  paused: boolean
  specialty: string // up to 150 characters
  avatarKey: string | null // 'mascot:A1' | 'upload:<bot id>:<version>' | null
  fallback: string // text shown when there is no picture (an emoji or the first letter of the name)
  home: boolean // whether the home workspace was found (can navigate)
  counts: { needsYou: number; inProgress: number; waiting: number; planned: number }
  working: number // agents that are working
  lastActivityAt: number | null
  lastSaid: string | null // up to 160 characters
}

export type Item = {
  uid: string
  number: number
  botId: string
  title: string // up to 140 characters
  status: 'needs_you' | 'in_progress' | 'waiting' | 'planned'
  chat: { id: string; kind: 'home' | 'chat'; title: string }
  madeByBotId: string | null
  question: null | {
    eventId: string
    text: string // the whole question: up to 4000 characters, marked when cut (400 when truncated.questions)
    gist: string
    decisions: { question: string; replies: { label: string; detail?: string; recommended: boolean }[]; multi: boolean }[]
  }
  wait: null | { text: string; at: number }
  links: { kind: 'dispatch' | 'pr' | 'automation' | 'url'; ref: string; state?: string; title?: string }[]
  lastActivityAt: number
  createdAt: number
  related: string[] // uids of linked items, when grouping is on: the surest first
  relatedConfidence?: Record<string, CorrelationConfidence> // by the uid in `related`; left out when that is empty
}

/** How sure it is that two items belong to one job (design 6.6). */
export type CorrelationConfidence = 'high' | 'medium' | 'low'

export type Agent = {
  key: string // opaque key the panel sends back to navigate
  botId: string | null // the bot it works under (null when unknown)
  kind: 'agent' | 'worker'
  provider: string
  state: 'working' | 'blocked' | 'waiting' | 'done' | 'failed' | 'unknown'
  title: string // up to 120 characters
  workspace: string // display name
  since: number | null
  canFocus: boolean
}

/** Where the panel asks to go (docs/design.md 10). */
export type NavigateTarget = { kind: 'bot'; botId: string } | { kind: 'agent'; key: string }

/** How the person got there; `none` is nowhere. */
export type NavigateAnswer = { how: 'terminal' | 'workspace' | 'none' }

export type Automation = {
  id: string
  name: string
  botId: string | null
  enabled: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  lastRun: 'ok' | 'skipped' | 'failed' | 'unknown'
}

export type Flow = {
  id: string
  at: number
  kind: 'handoff' | 'question' | 'status' | 'worker_done' | 'other'
  from: Party
  to: Party
  subject: string // up to 120 characters
  firstLine: string // up to 160 characters
  itemNumbers: number[]
}

export type Party = { kind: 'bot'; botId: string } | { kind: 'run' | 'worker' | 'items' | 'terminal' | 'unknown' }

export type Edge = {
  from: string // bot id; `from` hands work to `to`
  to: string
  kind: 'delegates' | 'asks'
  score: number // evidence score after decay
  mutual: boolean // similar evidence in the other direction too
  primary: boolean // part of the main hierarchy (design 6.2); every other edge is a secondary line
  lastAt: number
}

/** The structure name shown above an auto layout (design 6.3); the panel turns it into text. */
export type Structure = 'flat' | 'hub' | 'layered' | 'mesh' | 'mixed'

export type Signal = {
  kind: 'stale-needs-you' | 'orphan-in-progress' | 'failed-automation' | 'failed-worker' | 'blocked-agent' | 'long-waiting'
  botId: string | null
  itemUid?: string
  agentKey?: string
  automationId?: string
  since: number
  thresholdMinutes?: number // the setting a `stale-needs-you` was judged by
}

export type Score = { working: number; byProvider: Record<string, number>; needsYou: number; blocked: number; failed: number }

export type SourceStatus = {
  source: SourceKind
  ok: boolean
  lastOkAt: number | null
  error: null | { code: string; message: string } // message up to 160 characters, paths hidden
  coverage?: { done: number; total: number } // how far a per-bot (or per-item) read has got
}

export type HistoryEvent = {
  id: string
  at: number
  kind: string
  actor: string // a bot's name, or the kind of actor ('user', 'owner', ...; 'bot' or 'unknown' without a name)
  text: string // up to 4000 characters; may be empty
  truncated?: boolean
}

export type ItemHistoryAnswer = {
  events: HistoryEvent[] // oldest first
  more: boolean // there are older events than these
  /** Which question `questionText` is of, as `Item.question.eventId`; a read may know a newer one than the Snapshot. */
  questionEventId?: string
  /** When the item's latest question text is present in `bot item show`, cleaned up to 4000 code points. */
  questionText?: string
  /** True when the original question text exceeded 4000 code points. */
  questionTruncated?: boolean
}
