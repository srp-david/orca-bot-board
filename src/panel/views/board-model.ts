// What the board shows of a snapshot, before any element (docs/design.md 3.3, 6.5).
import { createEmptyLayout, resolveBoard, type BoardView, type InferredGraph, type Layout } from '../../board/layout.ts'
import type { Agent, Automation, Bot, Item, Signal, Snapshot } from '../../protocol.ts'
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
  blocked: number
  failed: number
  /** Signals that `blocked` and `failed` do not say already. */
  unusual: number
  /** The details above can be short of what was cut; `bot` and its counts are whole. */
  truncated: Snapshot['truncated']
}

const COUNTED_SIGNALS: readonly Signal['kind'][] = ['blocked-agent', 'failed-worker', 'failed-automation']

export function factsOf(snapshot: Snapshot): Map<string, BotFacts> {
  const agents = byBot(snapshot.agents)
  const items = byBot(snapshot.items)
  const automations = byBot(snapshot.automations)
  const unusual = byBot(snapshot.signals.filter((s) => !COUNTED_SIGNALS.includes(s.kind)))
  return new Map(
    snapshot.bots.map((bot) => {
      const its = { agents: agents.get(bot.id) ?? [], items: items.get(bot.id) ?? [], automations: automations.get(bot.id) ?? [] }
      const blocked = its.agents.filter((a) => a.kind === 'agent' && a.state === 'blocked').length
      const failed =
        its.agents.filter((a) => a.kind === 'worker' && a.state === 'failed').length +
        its.automations.filter((a) => a.lastRun === 'failed').length
      const state = stateOf(bot, blocked + failed > 0)
      return [bot.id, { bot, state, ...its, blocked, failed, unusual: unusual.get(bot.id)?.length ?? 0, truncated: snapshot.truncated }]
    }),
  )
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

/** The worker resolves edits over the same graph (snapshotLayoutContext in worker.ts). */
function inferredGraph({ bots, graph }: Snapshot): InferredGraph {
  const ids = bots.map((b) => b.id)
  const parent: Record<string, string | null> = Object.fromEntries(ids.map((id) => [id, null]))
  for (const e of graph.edges) if (e.primary) parent[e.to] = e.from
  return { bots: ids, parent, edges: graph.edges }
}

export function boardViewOf(snapshot: Snapshot, layout: Layout | null): BoardView {
  return resolveBoard(inferredGraph(snapshot), layout ?? createEmptyLayout(), snapshot.builtAt)
}

export function editContextOf(snapshot: Snapshot, now: number): EditContext {
  const graph = inferredGraph(snapshot)
  return { knownBotIds: graph.bots, graph, now }
}

export function itemsReadAt(snapshot: Snapshot): number | null {
  return snapshot.sources.find((s) => s.source === 'items')?.lastOkAt ?? null
}
