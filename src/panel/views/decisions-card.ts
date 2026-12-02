// One item that needs an answer (docs/design.md 3.2).
import type { Bot, Item, NavigateAnswer, NavigateTarget, Signal } from '../../protocol.ts'
import { duration, t, type MessageKey } from '../../shared/i18n/index.ts'
import { avatarDisplayOf, type PanelAvatarCache } from '../avatars.ts'
import { button, copyText, createFilled, createToggle, element, setAttribute, setText } from '../dom.ts'
import type { RelatedItem } from './board-model.ts'
import { createHistoryView, historyKey, type HistoryCache } from './decisions-history.ts'
import { createChoice, createMultiNote, createWholeQuestion, questionLine, questionText } from './decisions-question.ts'
import { ruleText } from './decisions-signals.ts'

export type CardDeps = {
  avatars: Pick<PanelAvatarCache, 'get'>
  history: HistoryCache
  navigate(target: NavigateTarget): Promise<NavigateAnswer>
  now(): number
}

const PRESS_RESULT_SHOWN_MS = 3_000

export type CardView = {
  item: Item
  bot: Bot | undefined
  /** The Snapshot cut some questions short to fit. */
  someShortened: boolean
  stale: Signal | undefined
  related: readonly RelatedItem[]
  now: number
}

export type Card = { el: HTMLElement; update(view: CardView): void }

export type RelatedChips = { el: HTMLElement; update(item: Item, related: readonly RelatedItem[]): void }

export function createRelatedChips(document: Document): RelatedChips {
  const el = element(document, 'div', { className: 'related-chips' })
  const fill = createFilled(el)
  return {
    el,
    update(item, related) {
      el.hidden = related.length === 0
      const label = t('related.label')
      const chips = related.map((r) => ({ confidence: r.confidence, text: chipText(item, r) }))
      fill(el.hidden ? null : [label, chips], () => el.hidden ? [] : [
        element(document, 'span', { className: 'related-label', text: label }),
        ...chips.map(({ confidence, text }) =>
          element(document, 'span', { className: 'related-chip', text, attributes: { 'data-confidence': confidence } })),
      ])
    },
  }
}

function chipText(item: Item, { number, botId, bot, confidence }: RelatedItem): string {
  const who = botId === item.botId ? `#${number}` : `#${number} ${bot?.name ?? t('decisions.unknownBot')}`
  return `${who} · ${t(`related.confidence.${confidence}`)}`
}

export function createCard(document: Document, idPrefix: string, deps: CardDeps): Card {
  const avatar = element(document, 'span', { className: 'avatar', attributes: { 'aria-hidden': 'true' } })
  const name = element(document, 'span', { className: 'bot-name' })
  const number = element(document, 'span', { className: 'item-number' })
  const chat = element(document, 'span', { className: 'chat-title' })
  const waited = element(document, 'span', { className: 'row-time' })
  const staleBadge = element(document, 'span', { className: 'decision-stale' })
  const count = element(document, 'span', { className: 'badge decision-count' })
  const cutBadge = element(document, 'span', { className: 'question-cut' })
  const head = element(document, 'div', { className: 'decision-head' }, [avatar, name, number, chat, waited, staleBadge, count, cutBadge])

  const asked = element(document, 'p', { className: 'decision-question' })
  const choices = element(document, 'div', { className: 'decision-choices' })
  const fillChoices = createFilled(choices)

  const relatedChips = createRelatedChips(document)

  const wholeEl = element(document, 'div', { className: 'decision-whole', id: `${idPrefix}-whole` })
  const fillWhole = createFilled(wholeEl)
  let wholeOpen = false
  const wholeToggle = createToggle(document, 'card-toggle', wholeEl, () => {
    wholeOpen = !wholeOpen
    if (view !== null) update(view)
  })

  let pastOpenFor: string | null = null
  const past = createHistoryView(document, `${idPrefix}-past`, () => {
    if (view === null) return
    deps.history.ask(view.item)
    update(view)
    pastToggle.el.focus()
  })
  const pastToggle = createToggle(document, 'card-toggle', past.el, () => {
    if (view === null) return
    const { item } = view
    const key = historyKey(item)
    pastOpenFor = pastOpenFor === key ? null : key
    if (deps.history.get(item) === undefined) deps.history.ask(item)
    update(view)
  })

  const move = button(document, { className: 'action' }, [], () => void moveToBot())
  const copy = button(document, { className: 'action' }, [], () => {
    if (view !== null) say(copyText(document, String(view.item.number)) ? 'decisions.copied' : 'decisions.copyFailed')
  })
  const saidText = element(document, 'span', { className: 'said', attributes: { role: 'status' } })
  let said: { key: MessageKey; at: number } | null = null
  const actions = element(document, 'div', { className: 'decision-actions' }, [move, copy, saidText])

  const el = element(document, 'article', { className: 'decision-card' }, [
    head, asked, choices, relatedChips.el, wholeToggle.el, wholeEl, pastToggle.el, past.el, actions,
  ])
  let view: CardView | null = null

  async function moveToBot() {
    if (view === null) return
    const { how } = await deps.navigate({ kind: 'bot', botId: view.item.botId }).catch(() => ({ how: 'none' }))
    if (how === 'none') say('decisions.moveFailed')
  }

  function say(key: MessageKey) {
    said = { key, at: deps.now() }
    if (view !== null) update(view)
  }

  // A picture can be 2 MB: it is checked when it or the bot is another one, not each second.
  let avatarFrom: { bot: Bot | undefined; picture: string | null | undefined } | null = null
  let avatarShown: string | null = null

  function drawAvatar(bot: Bot | undefined) {
    const picture = bot?.avatarKey ? deps.avatars.get(bot.avatarKey) : null
    if (avatarFrom !== null && avatarFrom.bot === bot && avatarFrom.picture === picture) return
    avatarFrom = { bot, picture }
    const display = bot === undefined ? ({ kind: 'text', text: '?' } as const) : avatarDisplayOf(bot, deps.avatars)
    const shown = display.kind === 'image' ? display.src : `text:${display.text}`
    if (shown === avatarShown) return
    avatarShown = shown
    if (display.kind === 'text') {
      avatar.replaceChildren(element(document, 'span', { className: 'avatar-text', text: display.text }))
      return
    }
    const img = element(document, 'img', { className: 'avatar-image' })
    img.alt = ''
    img.src = display.src
    avatar.replaceChildren(img)
  }

  function update(next: CardView) {
    view = next
    const { item, bot, someShortened, stale, related, now } = next
    const { question } = item
    drawAvatar(bot)
    setText(name, bot?.name ?? t('decisions.unknownBot'))
    setText(number, `#${item.number}`)
    setText(chat, item.chat.title)
    chat.hidden = item.chat.title === ''
    setText(waited, t('decisions.waited', { duration: duration(Math.max(0, now - item.lastActivityAt)) }))

    setAttribute(el, 'data-stale', stale === undefined ? null : '')
    staleBadge.hidden = stale === undefined
    setText(staleBadge, t('decisions.staleBadge'))
    setAttribute(staleBadge, 'title', stale === undefined ? null : ruleText(stale))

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

    relatedChips.update(item, related)

    const history = deps.history.get(item)
    const answer = history?.kind === 'read' ? history.answer : null
    const shown = question === null ? null : questionText(question, someShortened, answer)
    cutBadge.hidden = shown === null || shown.cut === 'none'
    setText(cutBadge, t('decisions.cut'))
    wholeToggle.el.hidden = shown === null
    const whole = wholeOpen ? shown : null
    wholeToggle.update(t('decisions.whole'), whole !== null)
    fillWhole(whole && [whole, decisions, words], () => (whole === null ? [] : createWholeQuestion(document, whole, decisions)))

    const isPastOpen = pastOpenFor === historyKey(item)
    if (!isPastOpen) pastOpenFor = null
    pastToggle.update(t('decisions.past'), isPastOpen)
    past.update(isPastOpen ? history : undefined, now)

    const home = bot?.home === true
    setText(move, t('decisions.move'))
    move.disabled = !home
    setAttribute(move, 'title', home ? null : t('decisions.noHome'))
    setText(copy, t('decisions.copy'))
    if (said !== null && now - said.at >= PRESS_RESULT_SHOWN_MS) said = null
    setText(saidText, said === null ? '' : t(said.key))
  }

  return { el, update }
}
