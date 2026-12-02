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

export function detectSignals({ items, now, staleNeedsYouMinutes }: SignalInput): Signal[] {
  const olderThan = (at: number, ms: number) => now - at > ms
  return items
    .filter((i) => i.status === 'needs_you' && olderThan(i.lastActivityAt, staleNeedsYouMinutes * MINUTE))
    .map((i): Signal => ({ kind: 'stale-needs-you', botId: i.botId, itemUid: i.uid, since: i.lastActivityAt, thresholdMinutes: staleNeedsYouMinutes }))
}
