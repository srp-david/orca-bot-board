// Notifications of decisions that wait too long (docs/design.md 13). Their text holds bot names,
// counts and minutes only, since the operating system keeps a history of notifications.
import type { OrcaWorkerApi } from 'orca/worker'
import type { LayoutStorage } from './board/layout-store.ts'
import type { Item, Snapshot } from './protocol.ts'
import type { Clock } from './schedule/scheduler.ts'
import type { WorkerSettings } from './settings.ts'
import { t } from './shared/i18n/index.ts'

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

export function staleDecisions(snapshot: Snapshot, staleNeedsYouMinutes: number): StaleDecision[] {
  const items = new Map(snapshot.items.map((i) => [i.uid, i]))
  return snapshot.signals.flatMap((s) => {
    const item = s.kind === 'stale-needs-you' && s.itemUid !== undefined ? items.get(s.itemUid) : undefined
    return item?.status === 'needs_you' ? [{ item, minutes: s.thresholdMinutes ?? staleNeedsYouMinutes }] : []
  })
}

export function notificationOf(decisions: readonly StaleDecision[], bots: Snapshot['bots']): { title: string; body: string } {
  const { item, minutes } = decisions[0]
  const bot = bots.find((b) => b.id === item.botId)?.name ?? t('decisions.unknownBot')
  return { title: t('notify.title'), body: t('notify.one', { bot, minutes }) }
}

export function createNotifier({ host }: NotifierDeps): Notifier {
  return {
    async check(snapshot, settings) {
      if (!settings.notifyStaleDecisions || settings.demoData || !host.has('notifications.show')) return
      const stale = staleDecisions(snapshot, settings.staleNeedsYouMinutes)
      if (stale.length === 0) return
      await host.call('notifications.show', notificationOf(stale, snapshot.bots))
    },
  }
}
