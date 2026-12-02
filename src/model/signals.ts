// Stale and unusual states, guessed from what was read (docs/design.md 6.5).
// Pure: no Node modules, no host calls, no clock.
import type { Agent, Automation, Item, Signal } from '../protocol.ts'

export type SignalInput = {
  items: readonly Item[]
  agents: readonly Agent[]
  automations: readonly Automation[]
  now: number
  staleNeedsYouMinutes: number
  /** The keys of the workers whose `attention` tells a failure. */
  workerAttentionFailedKeys?: ReadonlySet<string>
  /** From a dispatch id to the `Agent.key` of its worker. */
  workerKey?: (dispatchId: string) => string
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Over the limit, not at it. */
const isOlder = (now: number, at: number, limit: number) => now - at > limit

function staleNeedsYou({ items, now, staleNeedsYouMinutes }: SignalInput): Signal[] {
  return items
    .filter((i) => i.status === 'needs_you' && isOlder(now, i.lastActivityAt, staleNeedsYouMinutes * MINUTE))
    .map((i) => ({ kind: 'stale-needs-you', botId: i.botId, itemUid: i.uid, since: i.lastActivityAt, thresholdMinutes: staleNeedsYouMinutes }))
}

function orphanInProgress({ items, agents, now, workerKey = (id) => id }: SignalInput): Signal[] {
  const working = agents.filter((a) => a.state === 'working')
  const workingBots = new Set(working.map((a) => a.botId))
  const workingWorkers = new Set(working.filter((a) => a.kind === 'worker').map((a) => a.key))
  const isWorkedOn = (i: Item) =>
    workingBots.has(i.botId) || i.links.some((link) => link.kind === 'dispatch' && workingWorkers.has(workerKey(link.ref)))
  return items
    .filter((i) => i.status === 'in_progress' && isOlder(now, i.lastActivityAt, HOUR) && !isWorkedOn(i))
    .map((i) => ({ kind: 'orphan-in-progress', botId: i.botId, itemUid: i.uid, since: i.lastActivityAt }))
}

function failedAutomations({ automations, now }: SignalInput): Signal[] {
  return automations
    .filter((a) => a.lastRun === 'failed')
    .map((a) => ({ kind: 'failed-automation', botId: a.botId, automationId: a.id, since: a.lastRunAt ?? now }))
}

const FAILURE = /fail|error|abort|cancel|interrupt|timeout/i

export const hasFailureAttention = (entries: readonly string[]): boolean => entries.some((entry) => FAILURE.test(entry))

const NO_KEYS: ReadonlySet<string> = new Set()

function failedWorkers({ agents, now, workerAttentionFailedKeys = NO_KEYS }: SignalInput): Signal[] {
  return agents
    .filter((a) => a.kind === 'worker' && (a.state === 'failed' || workerAttentionFailedKeys.has(a.key)))
    .filter((a) => a.since === null || !isOlder(now, a.since, DAY))
    .map((a) => ({ kind: 'failed-worker', botId: a.botId, agentKey: a.key, since: a.since ?? now }))
}

function blockedAgents({ agents, now }: SignalInput): Signal[] {
  return agents
    .filter((a) => a.kind === 'agent' && a.state === 'blocked')
    .map((a) => ({ kind: 'blocked-agent', botId: a.botId, agentKey: a.key, since: a.since ?? now }))
}

function longWaiting({ items, now }: SignalInput): Signal[] {
  return items
    .filter((i) => i.status === 'waiting')
    .map((i): Signal => ({ kind: 'long-waiting', botId: i.botId, itemUid: i.uid, since: i.wait?.at ?? i.lastActivityAt }))
    .filter((s) => isOlder(now, s.since, DAY))
}

const targetOf = (s: Signal) => s.itemUid ?? s.automationId ?? s.agentKey ?? s.botId ?? ''
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** In the order the kinds have here, the oldest first within each, then by what they are about. */
export function detectSignals(input: SignalInput): Signal[] {
  return [staleNeedsYou, orphanInProgress, failedAutomations, failedWorkers, blockedAgents, longWaiting].flatMap((detect) =>
    detect(input).sort((a, b) => a.since - b.since || byText(targetOf(a), targetOf(b))),
  )
}
