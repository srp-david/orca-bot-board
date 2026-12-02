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
} from './model/guards.ts'
import type { RawInput, SourceRead, SourceReads } from './model/snapshot.ts'
import type { Snapshot } from './protocol.ts'
import type { Query } from './reader/allowlist.ts'
import type { Result } from './reader/orca-reader.ts'
import type { PlanInput, RawRead } from './schedule/scheduler.ts'

/** The next read of a source, from the one before: a good parse replaces it, a failure keeps its data. */
function next<T>(before: SourceRead<T> | null | undefined, result: Result, parse: (data: unknown) => ParseResult<T>, at: number): SourceRead<T> {
  const kept = { data: before?.data ?? null, lastOkAt: before?.lastOkAt ?? null }
  if (!result.ok) return { ...kept, error: result.error }
  const parsed = parse(result.data)
  if (!parsed.ok) return { ...kept, error: { code: 'invalid_output', message: parsed.reason } }
  return { data: parsed.value, lastOkAt: at, error: null }
}

type PerKey = 'items' | 'itemDetails' | 'work' | 'chats'
type Single = 'bots' | 'worktrees' | 'automations' | 'inbox' | 'workers'

/**
 * Where each data query lands in the RawInput (the report's table): a whole source, or one key of
 * a per-bot (per-item) source. The plugin's own `plugin.*` commands open the panel and are not data.
 */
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
  /** Keeps a read; false when it was not a data read (and so changed nothing). */
  add(read: RawRead): boolean
  /** The reads so far; reads added later do not change it. */
  raw(): RawInput
  /**
   * Bots whose chat count in the bot list differs from what it was when their chats were last read
   * well (or when the bot was first seen), so their chats are read first (design 8.3).
   */
  chatCountChanged(): string[]
}

export function createRawCollector(): RawCollector {
  const raw: RawInput = {}
  /** Per bot: its chat count when its chats were last read well, or when it was first seen. */
  const chatCountRead = new Map<string, number | null>()

  const chatCounts = (list: RawBotList | null | undefined) =>
    new Map((list?.bots ?? []).map((b) => [b.id, b.chats?.count ?? null]))

  /** A bot that left the bot list leaves nothing behind. */
  function forgetGone(list: RawBotList) {
    const ids = new Set(list.bots.map((b) => b.id))
    for (const field of ['items', 'work', 'chats'] as const) {
      const reads = raw[field]
      if (!reads) continue
      ;(raw as Record<string, unknown>)[field] = Object.fromEntries(Object.entries(reads).filter(([key]) => ids.has(key)))
    }
    for (const key of [...chatCountRead.keys()]) if (!ids.has(key)) chatCountRead.delete(key)
    for (const [bot, count] of chatCounts(list)) if (!chatCountRead.has(bot)) chatCountRead.set(bot, count)
  }

  return {
    add({ query, result, at }) {
      const route = ROUTES[query.kind]
      if (route === undefined) return false
      if ('key' in route) {
        const key = route.key(query)
        const reads: SourceReads<unknown> = raw[route.field] ?? {}
        const read = next(reads[key], result, route.parse, at)
        ;(raw as Record<string, unknown>)[route.field] = { ...reads, [key]: read }
        if (route.field === 'chats' && read.error === null) {
          chatCountRead.set(key, chatCounts(raw.bots?.data).get(key) ?? null)
        }
      } else {
        const read = next(raw[route.field] as SourceRead<unknown> | null | undefined, result, route.parse, at)
        ;(raw as Record<string, unknown>)[route.field] = read
        if (route.field === 'bots' && read.error === null) forgetGone(read.data as RawBotList)
      }
      return true
    },
    raw: () => ({ ...raw }),
    chatCountChanged() {
      const changed: string[] = []
      for (const [bot, count] of chatCounts(raw.bots?.data)) {
        if (chatCountRead.has(bot) && chatCountRead.get(bot) !== count) changed.push(bot)
      }
      return changed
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
