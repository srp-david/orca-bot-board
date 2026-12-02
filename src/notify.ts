// Notifications of decisions that wait too long (docs/design.md 13). Their text holds bot names,
// counts and minutes only, since the operating system keeps a history of notifications.
import type { OrcaWorkerApi } from 'orca/worker'
import type { LayoutStorage } from './board/layout-store.ts'
import type { Item, Snapshot } from './protocol.ts'
import type { Clock } from './schedule/scheduler.ts'
import type { WorkerSettings } from './settings.ts'
import { t } from './shared/i18n/index.ts'

export const NOTIFY_STORAGE_KEY = 'notify.v1'
export const COOLDOWN_MS = 10 * 60_000
const MAX_NAMED_BOTS = 3

export type NotifySettings = Pick<WorkerSettings, 'notifyStaleDecisions' | 'demoData' | 'staleNeedsYouMinutes'>

export type NotifierDeps = {
  host: OrcaWorkerApi['host']
  storage: Pick<LayoutStorage, 'get' | 'set'>
  clock: Pick<Clock, 'now'>
  log(message: string): void
  /** True once the worker stops: nothing is told from then on. */
  stopping(): boolean
}

export type Notifier = {
  /** Tells of the stale decisions not told yet. Never rejects. */
  check(snapshot: Snapshot, settings: NotifySettings): Promise<void>
}

type StaleDecision = { item: Item; minutes: number }

/** What was told: a key to when (epoch ms). A new question of an item has a new key. */
type Sent = Map<string, number>

export const notifyKey = (item: Item): string => `${item.uid}:${item.question?.eventId ?? 'no-question'}`

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parseSent(value: unknown): Sent {
  if (!isRecord(value) || !isRecord(value.sent)) return new Map()
  return new Map(Object.entries(value.sent) as [string, number][])
}

export function staleDecisions(snapshot: Snapshot, staleNeedsYouMinutes: number): StaleDecision[] {
  const items = new Map(snapshot.items.map((i) => [i.uid, i]))
  return snapshot.signals.flatMap((s) => {
    const item = s.kind === 'stale-needs-you' && s.itemUid !== undefined ? items.get(s.itemUid) : undefined
    return item?.status === 'needs_you' ? [{ item, minutes: s.thresholdMinutes ?? staleNeedsYouMinutes }] : []
  })
}

export function notificationOf(decisions: readonly StaleDecision[], bots: Snapshot['bots']): { title: string; body: string } {
  const nameOf = new Map(bots.map((b) => [b.id, b.name]))
  const names = [...new Set(decisions.map(({ item }) => nameOf.get(item.botId) ?? t('decisions.unknownBot')))]
  const { minutes } = decisions[0]
  const title = t('notify.title')
  if (decisions.length === 1) return { title, body: t('notify.one', { bot: names[0], minutes }) }
  const named = names.slice(0, MAX_NAMED_BOTS).join(', ')
  const others = names.length - MAX_NAMED_BOTS
  const told = others > 0 ? t('notify.moreBots', { bots: named, count: others }) : named
  return { title, body: t('notify.many', { count: decisions.length, bots: told, minutes }) }
}

export function createNotifier({ host, storage, clock }: NotifierDeps): Notifier {
  let sent: Sent | null = null
  let lastSentAt = -Infinity

  async function load(): Promise<Sent> {
    const stored = parseSent(await storage.get(NOTIFY_STORAGE_KEY))
    const now = clock.now()
    for (const at of stored.values()) if (at <= now) lastSentAt = Math.max(lastSentAt, at)
    return stored
  }

  return {
    async check(snapshot, settings) {
      if (!settings.notifyStaleDecisions || settings.demoData || !host.has('notifications.show')) return
      const stale = staleDecisions(snapshot, settings.staleNeedsYouMinutes)
      if (stale.length === 0) return
      sent ??= await load()
      const told = sent
      const untold = stale.filter(({ item }) => !told.has(notifyKey(item)))
      const now = clock.now()
      if (untold.length === 0 || now - lastSentAt < COOLDOWN_MS) return
      await host.call('notifications.show', notificationOf(untold, snapshot.bots))
      lastSentAt = now
      for (const { item } of untold) told.set(notifyKey(item), now)
      await storage.set(NOTIFY_STORAGE_KEY, { schema: 1, sent: Object.fromEntries(told) })
    },
  }
}
