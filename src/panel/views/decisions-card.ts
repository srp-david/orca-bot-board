// One item that needs an answer (docs/design.md 3.2).
import type { Bot, Item } from '../../protocol.ts'
import { duration, t } from '../../shared/i18n/index.ts'
import { avatarDisplayOf, type PanelAvatarCache } from '../avatars.ts'
import { createFilled, createToggle, element, setText } from '../dom.ts'
import { createHistoryView, historyKey, type HistoryCache } from './decisions-history.ts'
import { createChoice, createMultiNote, createWholeQuestion, questionLine, questionText } from './decisions-question.ts'

export type CardDeps = {
  avatars: Pick<PanelAvatarCache, 'get'>
  history: HistoryCache
}

export type CardView = {
  item: Item
  bot: Bot | undefined
  /** The Snapshot cut some questions short to fit. */
  shortened: boolean
  now: number
}

export type Card = { el: HTMLElement; update(view: CardView): void }

/** `id` is this card's own, for the ids of its parts. */
export function createCard(document: Document, id: string, deps: CardDeps): Card {
  const avatar = element(document, 'span', { className: 'avatar', attributes: { 'aria-hidden': 'true' } })
  const fillAvatar = createFilled(avatar)
  const name = element(document, 'span', { className: 'bot-name' })
  const number = element(document, 'span', { className: 'item-number' })
  const chat = element(document, 'span', { className: 'chat-title' })
  const waited = element(document, 'span', { className: 'row-time' })
  const count = element(document, 'span', { className: 'badge decision-count' })
  const cutBadge = element(document, 'span', { className: 'question-cut' })
  const head = element(document, 'div', { className: 'decision-head' }, [avatar, name, number, chat, waited, count, cutBadge])

  const asked = element(document, 'p', { className: 'decision-question' })
  const choices = element(document, 'div', { className: 'decision-choices' })
  const fillChoices = createFilled(choices)

  const wholeEl = element(document, 'div', { className: 'decision-whole', id: `${id}-whole` })
  const fillWhole = createFilled(wholeEl)
  let wholeOpen = false
  const wholeToggle = createToggle(document, 'card-toggle', wholeEl, () => {
    wholeOpen = !wholeOpen
    if (view !== null) update(view)
  })

  let pastOpenFor: string | null = null
  const past = createHistoryView(document, `${id}-past`, () => {
    if (view === null) return
    deps.history.ask(view.item)
    update(view)
    pastToggle.el.focus()
  })
  const pastToggle = createToggle(document, 'card-toggle', past.el, () => {
    if (view === null) return
    const { item } = view
    pastOpenFor = isPastOpen(item) ? null : historyKey(item)
    if (pastOpenFor !== null && deps.history.get(item) === undefined) deps.history.ask(item)
    update(view)
  })

  const el = element(document, 'article', { className: 'decision-card' }, [
    head, asked, choices, wholeToggle.el, wholeEl, pastToggle.el, past.el,
  ])
  let view: CardView | null = null

  function isPastOpen(item: Item) {
    return pastOpenFor === historyKey(item) && deps.history.get(item) !== undefined
  }

  function drawAvatar(bot: Bot | undefined) {
    const display = bot === undefined ? { kind: 'text' as const, text: '?' } : avatarDisplayOf(bot, deps.avatars)
    fillAvatar(display, () => {
      if (display.kind === 'text') return [element(document, 'span', { className: 'avatar-text', text: display.text })]
      const picture = element(document, 'img', { className: 'avatar-image' })
      picture.alt = ''
      picture.src = display.src
      return [picture]
    })
  }

  function update(next: CardView) {
    view = next
    const { item, bot, shortened, now } = next
    const { question } = item
    drawAvatar(bot)
    setText(name, bot?.name ?? t('decisions.unknownBot'))
    setText(number, `#${item.number}`)
    setText(chat, item.chat.title)
    chat.hidden = item.chat.title === ''
    setText(waited, t('decisions.waited', { duration: duration(Math.max(0, now - item.lastActivityAt)) }))

    const decisions = question?.decisions ?? []
    count.hidden = decisions.length < 2
    setText(count, `1/${decisions.length}`)
    setText(asked, questionLine(item))
    const first = decisions[0]
    const words = [t('decisions.recommended'), t('decisions.multi')]
    fillChoices([first, words], () =>
      first === undefined
        ? []
        : [...first.replies.map((reply) => createChoice(document, reply)), ...createMultiNote(document, first)],
    )

    const history = deps.history.get(item)
    const answer = history?.kind === 'read' ? history.answer : null
    const shown = question === null ? null : questionText(question, shortened, answer)
    cutBadge.hidden = shown === null || shown.cut === 'none'
    setText(cutBadge, t('decisions.cut'))
    wholeToggle.el.hidden = shown === null
    const whole = wholeOpen ? shown : null
    wholeToggle.update(t('decisions.whole'), whole !== null)
    fillWhole(whole && [whole, decisions, words], () => (whole === null ? [] : createWholeQuestion(document, whole, decisions)))

    pastToggle.update(t('decisions.past'), isPastOpen(item))
    past.update(isPastOpen(item) ? history : undefined, now)
  }

  return { el, update }
}
