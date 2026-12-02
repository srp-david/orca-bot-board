// Notifications of decisions that wait too long (docs/design.md 13). Their text holds bot names,
// counts and minutes only, since the operating system keeps a history of notifications.
import type { OrcaWorkerApi } from 'orca/worker'
import type { LayoutStorage } from './board/layout-store.ts'
import type { Item, Snapshot } from './protocol.ts'
import type { Clock } from './schedule/scheduler.ts'
import type { WorkerSettings } from './settings.ts'
import { t } from './shared/i18n/index.ts'

export const NOTIFY_STORAGE_KEY = 'notify.v1'
export const MAX_NOTIFY_KEYS = 500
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

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** What is stored; `newer` was written by a later version and must not be written over. */
type Stored = 'newer' | Sent

function parseStored(value: unknown): Stored {
  if (!isRecord(value)) return new Map()
  if (typeof value.schema === 'number' && value.schema > 1) return 'newer'
  if (value.schema !== 1 || !isRecord(value.sent)) return new Map()
  const entries = Object.entries(value.sent)
  return entries.every((e): e is [string, number] => isTime(e[1])) ? new Map(entries) : new Map()
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function toStored(sent: Sent) {
  const newest = [...sent].sort(([a, atA], [b, atB]) => atA - atB || byText(a, b)).slice(-MAX_NOTIFY_KEYS)
  return { schema: 1, sent: Object.fromEntries(newest) }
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
  let mayWrite = false
  let lastSentAt = -Infinity

  async function load(): Promise<Sent> {
    const stored = parseStored(await storage.get(NOTIFY_STORAGE_KEY))
    if (stored === 'newer') return new Map()
    mayWrite = true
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
      if (mayWrite) await storage.set(NOTIFY_STORAGE_KEY, toStored(told))
    },
  }
}
