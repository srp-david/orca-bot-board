// Past messages of an item, read only when the person opens them (docs/design.md 3.2, 8.4).
import type { HistoryEvent, Item, ItemHistoryAnswer } from '../../protocol.ts'
import { t, timeAgo, type MessageKey } from '../../shared/i18n/index.ts'
import { button, element, setText } from '../dom.ts'
import { hasOwnId } from './decisions-question.ts'
import { createRows, type Part, type Row } from './decisions-rows.ts'

export type History = { kind: 'reading' } | { kind: 'failed' } | { kind: 'read'; answer: ItemHistoryAnswer }

export type HistoryCache = {
  get(item: Item): History | undefined
  /** Drops what was read, or is being read, of an item that is not among these or has another question now. */
  keepOnly(items: readonly Item[]): void
  /** Asks for the item's history, unless it was read or is being read. */
  ask(item: Item): void
}

export type HistoryRequest = (botId: string, number: number) => Promise<ItemHistoryAnswer>

/**
 * A new question of the same item has its own key: what was read for the old one no longer counts.
 * One without an id of its own is told by all the Snapshot says of it.
 */
export function historyKey({ uid, question, lastActivityAt }: Item): string {
  if (question !== null && !hasOwnId(question)) return JSON.stringify([uid, question, lastActivityAt])
  return `${uid}:${question?.eventId ?? ''}`
}

export function createHistoryCache(request: HistoryRequest, changed: () => void): HistoryCache {
  type Kept = { key: string; history: History }
  const kept = new Map<Item['uid'], Kept>()

  const keptFor = (item: Item): Kept | undefined => {
    const entry = kept.get(item.uid)
    return entry?.key === historyKey(item) ? entry : undefined
  }

  async function read(item: Item) {
    const entry: Kept = { key: historyKey(item), history: { kind: 'reading' } }
    kept.set(item.uid, entry)
    const history = await request(item.botId, item.number).then(
      (answer): History => ({ kind: 'read', answer }),
      (): History => ({ kind: 'failed' }),
    )
    if (kept.get(item.uid) !== entry) return
    entry.history = history
    changed()
  }

  return {
    get: (item) => keptFor(item)?.history,
    keepOnly(items) {
      const current = new Map(items.map((item) => [item.uid, historyKey(item)]))
      for (const [uid, { key }] of kept) if (current.get(uid) !== key) kept.delete(uid)
    },
    ask(item) {
      const before = keptFor(item)?.history
      if (before === undefined || before.kind === 'failed') void read(item)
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
  if (history.answer.more) return 'history.more'
  return history.answer.events.length === 0 ? 'history.empty' : null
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
