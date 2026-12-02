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
  /**
   * Tells of the stale decisions not told yet. Never rejects. Checks run one after another, each on
   * the latest snapshot and settings given, so that none tells of what was answered or turned off since.
   */
  check(snapshot: Snapshot, settings: NotifySettings): Promise<void>
  /** Resolves when the checks asked for so far are done. */
  idle(): Promise<void>
}

/** A decision by what a notification may say of it (nothing of the item) and its key. `bot` is null when not on the board. */
type StaleDecision = { key: string; bot: string | null; minutes: number }

type EpochMs = number
type SentAt = Map<string, EpochMs>

export const notifyKey = (item: Item): string => `${item.uid}:${item.question?.eventId ?? 'no-question'}`

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const isTime = (v: unknown): v is EpochMs => typeof v === 'number' && Number.isFinite(v)

/** What is stored; `newer` was written by a later version and must not be written over. */
type Stored = 'newer' | SentAt

function parseStored(value: unknown): Stored {
  if (!isRecord(value)) return new Map()
  if (typeof value.schema === 'number' && value.schema > 1) return 'newer'
  if (value.schema !== 1 || !isRecord(value.sent)) return new Map()
  const entries = Object.entries(value.sent)
  return entries.every((e): e is [string, EpochMs] => isTime(e[1])) ? new Map(entries) : new Map()
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function toStored(sentAt: SentAt) {
  const newest = [...sentAt].sort(([a, atA], [b, atB]) => atA - atB || byText(a, b)).slice(-MAX_NOTIFY_KEYS)
  return { schema: 1, sent: Object.fromEntries(newest) }
}

export function staleDecisions({ signals, items, bots }: Snapshot, staleNeedsYouMinutes: number): StaleDecision[] {
  const itemOf = new Map(items.map((i) => [i.uid, i]))
  const nameOf = new Map(bots.map((b) => [b.id, b.name]))
  return signals.flatMap((s) => {
    const item = s.kind === 'stale-needs-you' && s.itemUid !== undefined ? itemOf.get(s.itemUid) : undefined
    if (item?.status !== 'needs_you') return []
    return [{ key: notifyKey(item), bot: nameOf.get(item.botId) ?? null, minutes: s.thresholdMinutes ?? staleNeedsYouMinutes }]
  })
}

export function notificationOf(decisions: readonly StaleDecision[]): { title: string; body: string } {
  const names = [...new Set(decisions.map(({ bot }) => bot ?? t('decisions.unknownBot')))]
  const { minutes } = decisions[0]
  const title = t('notify.title')
  if (decisions.length === 1) return { title, body: t('notify.one', { bot: names[0], minutes }) }
  const named = names.slice(0, MAX_NAMED_BOTS).join(', ')
  const others = names.length - MAX_NAMED_BOTS
  const told = others > 0 ? t('notify.moreBots', { bots: named, count: others }) : named
  return { title, body: t('notify.many', { count: decisions.length, bots: told, minutes }) }
}

export function createNotifier({ host, storage, clock, log, stopping }: NotifierDeps): Notifier {
  const sentAt: SentAt = new Map()
  let store: 'unread' | 'ours' | 'newer' = 'unread'
  let unsaved = false
  let lastSentAt = -Infinity
  let latest: { snapshot: Snapshot; settings: NotifySettings } | null = null
  let checking: Promise<void> = Promise.resolve()

  /** Until a read succeeds nothing is written: it would lose the keys stored before. */
  async function load(): Promise<void> {
    if (store !== 'unread') return
    let stored: Stored
    try {
      stored = parseStored(await storage.get(NOTIFY_STORAGE_KEY))
    } catch {
      log('the notifications sent before could not be read; a later check tries again')
      return
    }
    store = stored === 'newer' ? 'newer' : 'ours'
    if (stored === 'newer') return
    const now = clock.now()
    for (const [key, at] of stored) {
      const told = sentAt.get(key) ?? at
      if (at <= now) lastSentAt = Math.max(lastSentAt, at)
      sentAt.set(key, at <= now ? Math.max(told, at) : told)
    }
  }

  async function save(): Promise<void> {
    if (store !== 'ours' || !unsaved) return
    try {
      await storage.set(NOTIFY_STORAGE_KEY, toStored(sentAt))
      unsaved = false
    } catch {
      log('the notifications sent could not be saved; a later check tries again')
    }
  }

  async function show(decisions: readonly StaleDecision[]): Promise<boolean> {
    const delivered = await host.call('notifications.show', notificationOf(decisions)).then(
      (result) => result.delivered !== false,
      () => false,
    )
    if (!delivered) log('a notification could not be shown; a later check tries again')
    return delivered
  }

  /** What the latest check was given, or null while nothing may be told. */
  function telling() {
    if (latest === null || stopping() || !host.has('notifications.show')) return null
    return latest.settings.notifyStaleDecisions && !latest.settings.demoData ? latest : null
  }

  function untold(): StaleDecision[] {
    const on = telling()
    if (on === null) return []
    return staleDecisions(on.snapshot, on.settings.staleNeedsYouMinutes).filter(({ key }) => !sentAt.has(key))
  }

  async function checkNow(): Promise<void> {
    if (untold().length > 0 || (unsaved && telling() !== null)) {
      await load()
      const decisions = untold()
      const now = clock.now()
      if (decisions.length > 0 && now - lastSentAt >= COOLDOWN_MS && (await show(decisions))) {
        lastSentAt = now
        for (const { key } of decisions) sentAt.set(key, now)
        unsaved = true
      }
    }
    await save()
  }

  return {
    check(snapshot, settings) {
      latest = { snapshot, settings }
      checking = checking.then(checkNow).catch(() => log('the stale decisions could not be checked'))
      return checking
    },
    idle: () => checking,
  }
}
