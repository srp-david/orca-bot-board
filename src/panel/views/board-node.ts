// One bot's line, in the graph and in the list (docs/design.md 3.3).
import type { NavigateTarget } from '../../protocol.ts'
import { t, timeAgo } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import { BLOCKED_SIGNALS, FAILED_SIGNALS, UNUSUAL_SIGNALS, ofKinds, type BotFacts } from './board-model.ts'
import { rulesText } from './decisions-signals.ts'

export type NodeActions = { selectBot(botId: string): void; navigate(target: NavigateTarget): void }

export type NodeState = {
  now: number
  itemsReadAt: number | null
  selected: boolean
  /** While editing a press selects, and nothing on the line leaves the board (design 7.1). */
  editing?: boolean
  cardId: string
  /** How it stands to other bots, in words, for who does not see the lines. */
  relation?: string
  suggestion?: string
}

export type BotNode = { el: HTMLElement; update(facts: BotFacts, state: NodeState): void }

/** What matters most first: a line too narrow for all of them shows the first ones. */
const BADGES = ['needsYou', 'blocked', 'failed', 'working', 'unusual'] as const
const GLYPHS: Record<(typeof BADGES)[number], string> = { working: '▶', needsYou: '?', blocked: '!', failed: '✕', unusual: '⚠' }

export function createBotNode(document: Document, botId: string, actions: NodeActions): BotNode {
  const span = (className: string) => element(document, 'span', { className })
  const hidden = { 'aria-hidden': 'true' }
  const avatar = element(document, 'span', { className: 'avatar', attributes: hidden })
  const name = span('bot-name')
  const provider = span('bot-provider')
  const badges = BADGES.map((kind) => {
    const glyph = element(document, 'span', { className: 'bot-badge-glyph', text: GLYPHS[kind], attributes: hidden })
    const label = span('bot-badge-label')
    return { kind, label, el: element(document, 'span', { className: `bot-badge bot-badge-${kind}` }, [glyph, label]) }
  })
  const quiet = span('bot-quiet')
  const activity = span('bot-activity')
  const itemsRead = span('bot-items-read')
  const relation = span('visually-hidden')
  const suggestion = span('bot-suggestion')
  const main = button(
    document,
    { className: 'bot-main' },
    [
      avatar,
      element(document, 'span', { className: 'bot-title' }, [name, provider]),
      element(document, 'span', { className: 'bot-status' }, [...badges.map(({ el }) => el), quiet]),
      element(document, 'span', { className: 'bot-times' }, [activity, itemsRead]),
      suggestion,
      relation,
    ],
    () => actions.selectBot(botId),
  )

  // A bot's name comes from outside, so it goes in as text, never in an attribute (design 12.3).
  const homeGlyph = element(document, 'span', { text: '↗', attributes: hidden })
  const homeName = span('visually-hidden')
  const home = button(document, { className: 'bot-home' }, [homeGlyph, homeName], () => actions.navigate({ kind: 'bot', botId }))
  const el = element(document, 'div', { className: 'bot-node', attributes: { 'data-bot-id': botId } }, [main, home])

  return {
    el,
    update({ bot, state, signals, blocked, failed, unusual }, { now, itemsReadAt, selected, editing = false, cardId, ...words }) {
      const counts = { working: bot.working, needsYou: bot.counts.needsYou, blocked, failed, unusual }
      const rules: Partial<Record<(typeof BADGES)[number], string>> = {
        blocked: rulesText(ofKinds(signals, BLOCKED_SIGNALS)),
        failed: rulesText(ofKinds(signals, FAILED_SIGNALS)),
        unusual: rulesText(ofKinds(signals, UNUSUAL_SIGNALS)),
      }
      setText(avatar, bot.fallback)
      setText(name, bot.name)
      setText(provider, bot.provider)
      for (const { kind, label, el } of badges) {
        const text = t(`node.${kind}`, { count: counts[kind] })
        const rule = counts[kind] === 0 ? undefined : rules[kind]
        setText(label, text)
        el.hidden = counts[kind] === 0
        setAttribute(el, 'title', rule ?? null)
        // A plain span may not be named, so a guess is an image with its words as the name.
        setAttribute(el, 'role', rule === undefined ? null : 'img')
        setAttribute(el, 'aria-label', rule === undefined ? null : text)
      }
      quiet.hidden = badges.some(({ el }) => !el.hidden)
      setText(quiet, t(state === 'waiting' ? 'node.waiting' : 'node.idle'))
      const ago = (at: number) => timeAgo(Math.max(0, now - at))
      setText(activity, bot.lastActivityAt === null ? t('node.noActivity') : t('node.activity', { ago: ago(bot.lastActivityAt) }))
      setText(itemsRead, itemsReadAt === null ? t('node.itemsUnread') : t('node.itemsRead', { ago: ago(itemsReadAt) }))
      setText(suggestion, words.suggestion ?? '')
      suggestion.hidden = words.suggestion === undefined
      setText(relation, words.relation ?? '')
      setAttribute(main, 'aria-expanded', String(selected))
      setAttribute(main, 'aria-controls', selected ? cardId : null)
      setAttribute(el, 'data-selected', selected ? '' : null)
      home.hidden = editing
      home.disabled = !bot.home
      setText(homeName, t(bot.home ? 'node.home' : 'node.noHome', { name: bot.name }))
    },
  }
}
