// What the board shows of a snapshot, before any element (docs/design.md 3.3, 6.5).
import { createEmptyLayout, resolveBoard, type BoardView, type Layout } from '../../board/layout.ts'
import type { Agent, Automation, Bot, CorrelationConfidence, Item, Signal, Snapshot } from '../../protocol.ts'
import { inferredGraphOf } from '../../shared/auto-layout.ts'
import type { EditContext } from '../board-edit.ts'
import type { BoardFilter } from '../store.ts'

/** What a bot is in, the first that fits (design 3.3). */
export const BOT_STATES = ['needsYou', 'stuck', 'working', 'waiting', 'idle'] as const
export type BotState = (typeof BOT_STATES)[number]

export type BotFacts = {
  bot: Bot
  state: BotState
  agents: Agent[]
  items: Item[]
  automations: Automation[]
  signals: Signal[]
  relatedOf(item: Item): RelatedItem[]
  blocked: number
  failed: number
  /** Signals that no other badge, and no other screen, says already (design 6.5). */
  unusual: number
  /** The details above can be short of what was cut; `bot` and its counts are whole. */
  truncated: Snapshot['truncated']
}

export const BLOCKED_SIGNALS: readonly Signal['kind'][] = ['blocked-agent']
export const FAILED_SIGNALS: readonly Signal['kind'][] = ['failed-automation', 'failed-worker']
export const UNUSUAL_SIGNALS: readonly Signal['kind'][] = ['orphan-in-progress']

export const ofKinds = (signals: readonly Signal[], kinds: readonly Signal['kind'][]): Signal[] => signals.filter((s) => kinds.includes(s.kind))

/** A Snapshot that has no signals though its score counts some (the builder makes none such): the states tell whose they are. */
function signalsOf({ signals, score, agents, automations, builtAt }: Snapshot): readonly Signal[] {
  if (signals.length > 0) return signals
  const runs = score.failed > 0 ? automations.filter((a) => a.lastRun === 'failed') : []
  const workers = score.failed > 0 ? agents.filter((a) => a.kind === 'worker' && a.state === 'failed') : []
  const blocked = score.blocked > 0 ? agents.filter((a) => a.kind === 'agent' && a.state === 'blocked') : []
  return [
    ...runs.map((a): Signal => ({ kind: 'failed-automation', botId: a.botId, automationId: a.id, since: a.lastRunAt ?? builtAt })),
    ...workers.map((a): Signal => ({ kind: 'failed-worker', botId: a.botId, agentKey: a.key, since: a.since ?? builtAt })),
    ...blocked.map((a): Signal => ({ kind: 'blocked-agent', botId: a.botId, agentKey: a.key, since: a.since ?? builtAt })),
  ]
}

export function factsOf(snapshot: Snapshot): Map<string, BotFacts> {
  const agents = byBot(snapshot.agents)
  const items = byBot(snapshot.items)
  const automations = byBot(snapshot.automations)
  const signals = byBot(signalsOf(snapshot))
  const relatedOf = relatedItemsIn(snapshot)
  return new Map(
    snapshot.bots.map((bot) => {
      const its = {
        agents: agents.get(bot.id) ?? [],
        items: items.get(bot.id) ?? [],
        automations: automations.get(bot.id) ?? [],
        signals: signals.get(bot.id) ?? [],
      }
      const blocked = ofKinds(its.signals, BLOCKED_SIGNALS).length
      const failed = ofKinds(its.signals, FAILED_SIGNALS).length
      const unusual = ofKinds(its.signals, UNUSUAL_SIGNALS).length
      const state = stateOf(bot, blocked + failed > 0)
      return [bot.id, { bot, state, ...its, relatedOf, blocked, failed, unusual, truncated: snapshot.truncated }]
    }),
  )
}

/** An item linked to another one, whose bot is `sameBot` or not (design 6.6). */
export type RelatedItem = { number: number; bot: Bot | undefined; sameBot: boolean; confidence: CorrelationConfidence }

export function relatedItemsIn({ items, bots }: Snapshot): (item: Item) => RelatedItem[] {
  const itemOf = new Map(items.map((i) => [i.uid, i]))
  const botOf = new Map(bots.map((b) => [b.id, b]))
  return ({ botId, related, relatedConfidence }) => related.flatMap((uid) => {
    const other = itemOf.get(uid)
    const confidence = relatedConfidence?.[uid]
    if (other === undefined || confidence === undefined) return []
    return [{ number: other.number, bot: botOf.get(other.botId), sameBot: other.botId === botId, confidence }]
  })
}

function byBot<T extends { botId: string | null }>(things: readonly T[]): Map<string | null, T[]> {
  const found = new Map<string | null, T[]>()
  for (const thing of things) {
    const those = found.get(thing.botId)
    if (those === undefined) found.set(thing.botId, [thing])
    else those.push(thing)
  }
  return found
}

function stateOf(bot: Bot, stuck: boolean): BotState {
  if (bot.counts.needsYou > 0) return 'needsYou'
  if (stuck) return 'stuck'
  if (bot.working > 0) return 'working'
  return bot.counts.waiting > 0 ? 'waiting' : 'idle'
}

/** Which bots the scoreboard's numbers count (design 3.1); the score itself is made the same way in the worker. */
function fits({ bot, agents, blocked, failed }: BotFacts, filter: BoardFilter): boolean {
  switch (filter?.kind) {
    case undefined: return true
    case 'working': return bot.working > 0
    case 'provider': return agents.some((a) => a.kind === 'agent' && a.state === 'working' && a.provider === filter.provider)
    case 'blocked': return blocked > 0
    case 'failed': return failed > 0
  }
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function listedBots(facts: Iterable<BotFacts>, filter: BoardFilter): BotFacts[] {
  return [...facts]
    .filter((f) => fits(f, filter))
    .sort((a, b) =>
      BOT_STATES.indexOf(a.state) - BOT_STATES.indexOf(b.state) || byText(a.bot.name, b.bot.name) || byText(a.bot.id, b.bot.id))
}

export function rememberLast<A extends readonly unknown[], R>(compute: (...args: A) => R): (...args: A) => R {
  let last: { args: A; result: R } | null = null
  return (...args) => {
    if (last === null || args.some((arg, i) => !Object.is(arg, last?.args[i]))) last = { args, result: compute(...args) }
    return last.result
  }
}

export function boardViewOf(snapshot: Snapshot, layout: Layout | null): BoardView {
  return resolveBoard(inferredGraphOf(snapshot), layout ?? createEmptyLayout(), snapshot.builtAt)
}

export function editContextOf(snapshot: Snapshot, now: number): EditContext {
  const graph = inferredGraphOf(snapshot)
  return { knownBotIds: graph.bots, graph, now }
}

export function itemsReadAt(snapshot: Snapshot): number | null {
  return snapshot.sources.find((s) => s.source === 'items')?.lastOkAt ?? null
}
