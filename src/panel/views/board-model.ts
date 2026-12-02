// What the board shows of a snapshot, before any element (docs/design.md 3.3, 6.5).
import { createEmptyLayout, resolveBoard, type BoardView, type Layout } from '../../board/layout.ts'
import type { Agent, Automation, Bot, Item, Signal, Snapshot } from '../../protocol.ts'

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
}

/** Counted as `blocked` or `failed`, from the agents, workers and automations themselves. */
const COUNTED_SIGNALS: readonly Signal['kind'][] = ['blocked-agent', 'failed-worker', 'failed-automation']

export function factsOf(snapshot: Snapshot): Map<string, BotFacts> {
  const agents = Map.groupBy(snapshot.agents, (a) => a.botId)
  const items = Map.groupBy(snapshot.items, (i) => i.botId)
  const automations = Map.groupBy(snapshot.automations, (a) => a.botId)
  const unusual = Map.groupBy(snapshot.signals.filter((s) => !COUNTED_SIGNALS.includes(s.kind)), (s) => s.botId)
  return new Map(
    snapshot.bots.map((bot) => {
      const its = { agents: agents.get(bot.id) ?? [], items: items.get(bot.id) ?? [], automations: automations.get(bot.id) ?? [] }
      const blocked = its.agents.filter((a) => a.kind === 'agent' && a.state === 'blocked').length
      const failed =
        its.agents.filter((a) => a.kind === 'worker' && a.state === 'failed').length +
        its.automations.filter((a) => a.lastRun === 'failed').length
      const state = stateOf(bot, blocked + failed > 0)
      return [bot.id, { bot, state, ...its, blocked, failed, unusual: unusual.get(bot.id)?.length ?? 0 }]
    }),
  )
}

function stateOf(bot: Bot, stuck: boolean): BotState {
  if (bot.counts.needsYou > 0) return 'needsYou'
  if (stuck) return 'stuck'
  if (bot.working > 0) return 'working'
  return bot.counts.waiting > 0 ? 'waiting' : 'idle'
}

/** The worker resolves edits over the same graph (snapshotLayoutContext in worker.ts). */
export function boardViewOf({ bots, graph, builtAt }: Snapshot, layout: Layout | null): BoardView {
  const ids = bots.map((b) => b.id)
  const parent: Record<string, string | null> = Object.fromEntries(ids.map((id) => [id, null]))
  for (const e of graph.edges) if (e.primary) parent[e.to] = e.from
  return resolveBoard({ bots: ids, parent, edges: graph.edges }, layout ?? createEmptyLayout(), builtAt)
}

/** Every bot's items are one source, so this holds for each bot (design 5.1). */
export function itemsReadAt(snapshot: Snapshot): number | null {
  return snapshot.sources.find((s) => s.source === 'items')?.lastOkAt ?? null
}
