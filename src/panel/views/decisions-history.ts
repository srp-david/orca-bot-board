// Past messages of an item, read only when the person opens them (docs/design.md 3.2, 8.4).
import type { HistoryEvent, Item, ItemHistoryAnswer } from '../../protocol.ts'
import { t, timeAgo, type MessageKey } from '../../shared/i18n/index.ts'
import { button, element, setText } from '../dom.ts'
import { createRows, type Part, type Row } from './decisions-rows.ts'

export type History = { kind: 'reading' } | { kind: 'failed' } | { kind: 'read'; answer: ItemHistoryAnswer }

export type HistoryCache = {
  get(item: Item): History | undefined
  /** Asks for the item's history, unless it was read or is being read. */
  ask(item: Item): void
}

export type HistoryRequest = (botId: string, number: number) => Promise<ItemHistoryAnswer>

const MAX_KEPT = 50

/** A new question of the same item has its own key: what was read for the old one no longer counts. */
export const historyKey = (item: Item): string => `${item.uid}:${item.question?.eventId ?? ''}`

export function createHistoryCache(request: HistoryRequest, changed: () => void): HistoryCache {
  const kept = new Map<string, History>()

  function keep(key: string, history: History) {
    kept.set(key, history)
    for (const [oldest, { kind }] of kept) {
      if (kept.size <= MAX_KEPT) return
      if (kind !== 'reading' && oldest !== key) kept.delete(oldest)
    }
  }

  async function read(key: string, { botId, number }: Item) {
    let history: History
    try {
      history = { kind: 'read', answer: await request(botId, number) }
    } catch {
      history = { kind: 'failed' }
    }
    keep(key, history)
    changed()
  }

  return {
    get: (item) => kept.get(historyKey(item)),
    ask(item) {
      const key = historyKey(item)
      const before = kept.get(key)
      if (before !== undefined && before.kind !== 'failed') return
      keep(key, { kind: 'reading' })
      void read(key, item)
    },
  }
}

const ACTORS = new Map<string, MessageKey>([
  ['bot', 'history.actor.bot'], ['user', 'history.actor.user'], ['owner', 'history.actor.owner'], ['unknown', 'history.actor.unknown'],
])

const KINDS = new Map<string, MessageKey>([
  ['made', 'history.kind.made'], ['status', 'history.kind.status'], ['comment', 'history.kind.comment'], ['answer', 'history.kind.answer'],
])

const labelOf = (labels: ReadonlyMap<string, MessageKey>, word: string): string => {
  const key = labels.get(word)
  return key === undefined ? word : t(key)
}

function eventRow({ actor, kind, at, text, truncated }: HistoryEvent): Row {
  const body: Part[] = text === '' ? [] : [{ className: 'event-text', text }]
  if (truncated) body.push({ className: 'cut-note', text: t('history.cut') })
  return {
    head: [{ className: 'bot-name', text: labelOf(ACTORS, actor) }, { className: 'event-kind', text: labelOf(KINDS, kind) }],
    at,
    body,
  }
}

function messageOf(history: History): MessageKey | null {
  if (history.kind === 'reading') return 'history.reading'
  if (history.kind === 'failed') return 'history.failed'
  if (history.answer.events.length === 0) return 'history.empty'
  return history.answer.more ? 'history.more' : null
}

export type HistoryView = { el: HTMLElement; update(history: History | undefined, now: number): void }

export function createHistoryView(document: Document, id: string, retry: () => void): HistoryView {
  const message = element(document, 'p', { className: 'note', attributes: { 'aria-live': 'polite' } })
  const again = button(document, { className: 'history-retry' }, [], retry)
  const list = element(document, 'ul', { className: 'rows' })
  const rows = createRows(document, list, timeAgo)
  const el = element(document, 'div', { className: 'decision-past', id }, [message, again, list])
  return {
    el,
    update(history, now) {
      const key = history === undefined ? null : messageOf(history)
      setText(message, key === null ? '' : t(key))
      message.hidden = key === null
      setText(again, t('history.retry'))
      again.hidden = history?.kind !== 'failed'
      rows.update(history?.kind === 'read' ? history.answer.events.map(eventRow) : [], now)
    },
  }
}
