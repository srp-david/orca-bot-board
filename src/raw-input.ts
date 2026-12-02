// Between the Scheduler and SnapshotBuilder (docs/design.md 4.1, 8.3, 11): the reads coming in are
// kept as a RawInput, the last good value of each with its latest error, and the latest Snapshot
// tells the Scheduler which bots there are and which to read first.
import {
  parseAutomationsList,
  parseBotChats,
  parseBotItemList,
  parseBotItemShow,
  parseBotList,
  parseBotWorkList,
  parseOrchestrationInbox,
  parseOrchestrationWorkerList,
  parseWorktreePs,
  type ParseResult,
  type RawBotList,
  type RawInboxMessage,
} from './model/guards.ts'
import { resolveHandles, type RawInput, type SourceRead, type SourceReads } from './model/snapshot.ts'
import type { Snapshot } from './protocol.ts'
import type { Query } from './reader/allowlist.ts'
import type { Result } from './reader/orca-reader.ts'
import type { PlanInput, RawRead } from './schedule/scheduler.ts'

function next<T>(before: SourceRead<T> | null | undefined, result: Result, parse: (data: unknown) => ParseResult<T>, at: number): SourceRead<T> {
  const kept = { data: before?.data ?? null, lastOkAt: before?.lastOkAt ?? null }
  if (!result.ok) return { ...kept, error: result.error }
  const parsed = parse(result.data)
  if (!parsed.ok) return { ...kept, error: { code: 'invalid_output', message: parsed.reason } }
  return { data: parsed.value, lastOkAt: at, error: null }
}

type PerKey = 'items' | 'itemDetails' | 'work' | 'chats'
type Single = 'bots' | 'worktrees' | 'automations' | 'inbox' | 'workers'

type Parse = (data: unknown) => ParseResult<unknown>
type Route = { field: Single; parse: Parse } | { field: PerKey; key: (query: Query) => string; parse: Parse }

const botOf = (query: Query) => (query as { bot: string }).bot

const ROUTES: Partial<Record<Query['kind'], Route>> = {
  'bot.list': { field: 'bots', parse: parseBotList },
  'bot.item.list': { field: 'items', key: botOf, parse: parseBotItemList },
  'bot.item.show': { field: 'itemDetails', key: (q) => (q as { item: string }).item, parse: parseBotItemShow },
  'bot.work.list': { field: 'work', key: botOf, parse: parseBotWorkList },
  'bot.chats': { field: 'chats', key: botOf, parse: parseBotChats },
  'worktree.ps': { field: 'worktrees', parse: parseWorktreePs },
  'automations.list': { field: 'automations', parse: parseAutomationsList },
  'orchestration.inbox': { field: 'inbox', parse: parseOrchestrationInbox },
  'orchestration.workerList': { field: 'workers', parse: parseOrchestrationWorkerList },
}

export type RawCollector = {
  /** Keeps a read; false when it changed nothing: not a data read, or of a bot that has left the bot list. */
  add(read: RawRead): boolean
  /** The reads so far; reads added later do not change it. */
  raw(): RawInput
  /**
   * Bots whose chat count moved from one bot list to the next and whose chats have not been read
   * well since, so their chats are read first (design 8.3).
   */
  chatCountChanged(): string[]
}

export function createRawCollector(): RawCollector {
  const raw: RawInput = {}
  /** Each bot's chat count in the last bot list. */
  const chatCount = new Map<string, number | null>()
  const chatsMoved = new Set<string>()

  const isGone = (bot: string) => raw.bots?.data != null && !raw.bots.data.bots.some((b) => b.id === bot)

  function forgetGone(list: RawBotList) {
    const ids = new Set(list.bots.map((b) => b.id))
    for (const field of ['items', 'work', 'chats'] as const) {
      const reads = raw[field]
      if (!reads) continue
      ;(raw as Record<string, unknown>)[field] = Object.fromEntries(Object.entries(reads).filter(([key]) => ids.has(key)))
    }
    for (const bot of [...chatCount.keys()]) {
      if (ids.has(bot)) continue
      chatCount.delete(bot)
      chatsMoved.delete(bot)
    }
  }

  function noteChatCounts(list: RawBotList) {
    for (const bot of list.bots) {
      const count = bot.chats?.count ?? null
      if (chatCount.has(bot.id) && chatCount.get(bot.id) !== count) chatsMoved.add(bot.id)
      chatCount.set(bot.id, count)
    }
  }

  return {
    add({ query, result, at }) {
      const route = ROUTES[query.kind]
      if (route === undefined) return false
      if ('key' in route) {
        const key = route.key(query)
        if ('bot' in query && isGone(query.bot)) return false
        const reads: SourceReads<unknown> = raw[route.field] ?? {}
        const read = next(reads[key], result, route.parse, at)
        ;(raw as Record<string, unknown>)[route.field] = { ...reads, [key]: read }
        if (route.field === 'chats' && read.error === null) chatsMoved.delete(key)
      } else {
        const read = next(raw[route.field] as SourceRead<unknown> | null | undefined, result, route.parse, at)
        ;(raw as Record<string, unknown>)[route.field] = read
        if (route.field === 'bots' && read.error === null) {
          forgetGone(read.data as RawBotList)
          noteChatCounts(read.data as RawBotList)
        }
      }
      return true
    },
    raw: () => ({ ...raw }),
    chatCountChanged: () => [...chatsMoved],
  }
}

/** The mail that is relation evidence (design 6.2). */
const RELATION_MAIL: readonly string[] = ['handoff', 'status', 'question']

/** How much mail waits at most; the lowest sequences go first. */
export const WAITING_MAIL_MAX = 500

export type RelationMail = {
  /** Notes a read the collector has just kept. */
  add(read: RawRead): void
  /** What the relations may be updated from now; null while they may not be. */
  input(): RawInput | null
  /** An update with `input` is done: its mail need not be kept any more. */
  counted(input: RawInput): void
}

/**
 * The store counts mail once, by sequence, so what it cannot tell a bot by is lost for good (design
 * 5.2). Every known bot's chats are tried once before the first update. After that, mail with an
 * address nobody is known by yet waits one round, and the mail after it too: until the bot list was
 * read after it came, and the chats of every bot that list shows to be new or to have another number
 * of chats were tried, well or not. Whoever is still unknown then is not waited for any more.
 */
export function createRelationMail(collector: RawCollector): RelationMail {
  /** Numbers the reads, so one can be told to be after another. */
  let reads = 0
  let countedUpTo = -1
  /** Bots whose chats are to be tried, by the bot list that first showed it. */
  const chatsDue = new Map<string, number>()
  /** Mail not counted yet, by sequence; `listed` is the first good bot list after it came. */
  const waiting = new Map<number, { message: RawInboxMessage; listed: number | null }>()

  const bySequence = (a: { sequence: number }, b: { sequence: number }) => a.sequence - b.sequence

  return {
    add({ query }) {
      const read = ++reads
      const raw = collector.raw()
      if (query.kind === 'bot.chats') chatsDue.delete(query.bot)
      if (query.kind === 'bot.list' && raw.bots?.error === null) {
        const moved = collector.chatCountChanged()
        for (const { id } of raw.bots.data?.bots ?? []) {
          if ((!raw.chats?.[id] || moved.includes(id)) && !chatsDue.has(id)) chatsDue.set(id, read)
        }
        for (const mail of waiting.values()) mail.listed ??= read
      }
      if (query.kind !== 'orchestration.inbox') return
      for (const message of raw.inbox?.data?.messages ?? []) {
        if (!RELATION_MAIL.includes(message.type) || message.sequence <= countedUpTo || waiting.has(message.sequence)) continue
        waiting.set(message.sequence, { message, listed: null })
      }
      const over = [...waiting.keys()].sort((a, b) => a - b).slice(0, -WAITING_MAIL_MAX)
      for (const sequence of over) waiting.delete(sequence)
    },

    input() {
      const raw = collector.raw()
      const bots = raw.bots?.data?.bots
      if (bots === undefined || !bots.every((bot) => Object.hasOwn(raw.chats ?? {}, bot.id))) return null

      const hadRound = (listed: number | null) =>
        listed !== null && bots.every((bot) => (chatsDue.get(bot.id) ?? Infinity) > listed)
      const { partyOf } = resolveHandles(raw)
      const unknown = [...waiting.values()]
        .filter(({ message: m }) => [m.from_handle, m.to_handle].some((handle) => partyOf(handle).kind === 'unknown'))
        .sort((a, b) => bySequence(a.message, b.message))
      if (unknown.length > 0 && !hadRound(unknown[0]!.listed)) return null

      const inbox = raw.inbox?.data
      if (!inbox) return raw
      const end = unknown.find((mail) => !hadRound(mail.listed))?.message.sequence ?? Infinity
      const messages = new Map([...inbox.messages, ...[...waiting.values()].map((mail) => mail.message)].map((m) => [m.sequence, m]))
      const upToEnd = [...messages.values()].filter((m) => m.sequence < end).sort(bySequence)
      return { ...raw, inbox: { ...raw.inbox!, data: { ...inbox, messages: upToEnd } } }
    },

    counted(input) {
      for (const { sequence } of input.inbox?.data?.messages ?? []) countedUpTo = Math.max(countedUpTo, sequence)
      for (const sequence of [...waiting.keys()]) if (sequence <= countedUpTo) waiting.delete(sequence)
    },
  }
}

/** Design 8.3: mail in the last 10 minutes makes a bot urgent. */
export const URGENT_MAIL_MS = 10 * 60_000

/**
 * What the Scheduler plans a turn from (design 8.3), out of the latest Snapshot. An urgent bot has a
 * decision waiting or an item in progress, sent or got mail in the last 10 minutes, or has an agent
 * working. Only bots on the list count, in its order.
 */
export function planInputOf(snapshot: Snapshot, now: number, chatCountChanged: readonly string[]): PlanInput {
  const botIds = snapshot.bots.map((b) => b.id)
  const mailed = new Set<string>()
  for (const flow of snapshot.flows) {
    if (flow.at < now - URGENT_MAIL_MS) continue
    for (const party of [flow.from, flow.to]) if (party.kind === 'bot') mailed.add(party.botId)
  }
  const urgentBotIds = snapshot.bots
    .filter((b) => b.counts.needsYou > 0 || b.counts.inProgress > 0 || b.working > 0 || mailed.has(b.id))
    .map((b) => b.id)
  const known = new Set(botIds)
  return { botIds, urgentBotIds, chatCountChanged: chatCountChanged.filter((id) => known.has(id)) }
}
