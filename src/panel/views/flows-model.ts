// What the recent mail shows of a snapshot, before any element (docs/design.md 3.4).
import type { Flow } from '../../protocol.ts'
import { t } from '../../shared/i18n/index.ts'

export type FlowRun = {
  /** The id of its oldest mail: newer mail joining the run leaves it as it is. */
  key: string
  fromBotId: string
  toBotId: string
  /** Two or more, newest first. */
  flows: readonly Flow[]
}

export type FlowEntry = { kind: 'single'; flow: Flow } | ({ kind: 'run' } & FlowRun)

/** `flows` in their order, with mail one after the other from one bot to another as one run. */
export function groupFlows(flows: readonly Flow[]): FlowEntry[] {
  const groups: Flow[][] = []
  for (const flow of flows) {
    const last = groups.at(-1)
    if (last !== undefined && betweenSameBots(last[0], flow)) last.push(flow)
    else groups.push([flow])
  }
  return groups.map(entryOf)
}

function betweenSameBots(a: Flow, b: Flow): boolean {
  return a.from.kind === 'bot' && b.from.kind === 'bot' && a.from.botId === b.from.botId
    && a.to.kind === 'bot' && b.to.kind === 'bot' && a.to.botId === b.to.botId
}

function entryOf(flows: readonly Flow[]): FlowEntry {
  const { from, to } = flows[0]
  if (flows.length === 1 || from.kind !== 'bot' || to.kind !== 'bot') return { kind: 'single', flow: flows[0] }
  return { kind: 'run', key: flows[flows.length - 1].id, fromBotId: from.botId, toBotId: to.botId, flows }
}

/** The kind all of them are, or null. */
export function commonKind(flows: readonly Flow[]): Flow['kind'] | null {
  const { kind } = flows[0]
  return flows.every((f) => f.kind === kind) ? kind : null
}

const HOUR_MS = 3_600_000

export function flowsSummary(flows: readonly Flow[], now: number): string {
  const counts: Record<Flow['kind'], number> = { handoff: 0, question: 0, status: 0, worker_done: 0, other: 0 }
  const recent = flows.filter((f) => f.at >= now - HOUR_MS)
  if (recent.length === 0) return t('flows.hourNone')
  for (const { kind } of recent) counts[kind]++
  const hour = t('flows.hour', counts)
  return counts.other === 0 ? hour : t('flows.hourOther', { hour, count: counts.other })
}
