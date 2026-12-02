// The card a bot opens into, in the graph and in the list (docs/design.md 3.3).
import type { Agent, Automation, Item, Signal } from '../../protocol.ts'
import { duration, t, type MessageKey } from '../../shared/i18n/index.ts'
import { element, keyed, setAttribute, setChildren, setText } from '../dom.ts'
import { createAgentLine } from './board-agent.ts'
import type { BotFacts } from './board-model.ts'
import type { NodeActions } from './board-node.ts'
import { estimatedText, ruleText } from './decisions-signals.ts'

export type BotCard = { el: HTMLElement; update(facts: BotFacts, now: number): void }

type Line = { text: string; title: string | null }

export function createBotCard(document: Document, id: string, { navigate }: Pick<NodeActions, 'navigate'>): BotCard {
  const name = element(document, 'p', { className: 'card-name' })
  const doing = createPart('card.now')
  const open = createPart('card.open')
  const workers = createPart('card.workers')
  const automations = createPart('card.automation')
  const lastSaid = createPart('card.lastSaid')
  const parts = [doing, open, workers, automations, lastSaid]
  const el = element(document, 'div', { className: 'bot-card', id }, [name, ...parts.map((part) => part.el)])
  const workerOf = keyed(createWorker)

  function createWorker(key: string) {
    const line = createAgentLine(document, key, navigate)
    const mark = element(document, 'span', { className: 'worker-estimated' })
    line.el.append(mark)
    return {
      el: line.el,
      update(worker: Agent, failed: Signal | undefined) {
        line.update(worker)
        mark.hidden = failed === undefined
        setText(mark, estimatedText('failed-worker'))
        setAttribute(line.el, 'title', failed === undefined ? null : ruleText(failed))
      },
    }
  }

  function createPart(titleKey: MessageKey) {
    const title = element(document, 'h4', { className: 'card-title' })
    const list = element(document, 'ul', { className: 'card-lines', attributes: { role: 'list' } })
    const textLine = keyed(() => element(document, 'li', { className: 'card-line' }))
    return {
      list,
      el: element(document, 'div', { className: 'card-part' }, [title, list]),
      update(lines: readonly Line[], emptyKey: MessageKey, others: readonly HTMLElement[] = []) {
        setText(title, t(titleKey))
        const shown = lines.length + others.length === 0 ? [plain(t(emptyKey))] : lines
        const els = textLine(shown.map((_, i) => String(i)))
        for (const [i, { text, title }] of shown.entries()) {
          setText(els[i], text)
          setAttribute(els[i], 'title', title)
        }
        setChildren(list, [...els, ...others])
      },
    }
  }

  return {
    el,
    update({ bot, agents, items, automations: its, signals, truncated }, now) {
      setText(name, bot.name)
      doing.update(doingTexts(bot.counts.inProgress, items).map(plain), truncated.items ? 'card.omitted' : 'card.nowNone')
      open.update(openItemTexts(bot.counts, items).map(plain), 'card.openNone')
      const started = agents.filter((a) => a.kind === 'worker')
      const lines = workerOf(started.map((a) => a.key))
      const failed = new Map(signals.filter((s) => s.kind === 'failed-worker').map((s) => [s.agentKey, s]))
      for (const [i, worker] of started.entries()) lines[i].update(worker, failed.get(worker.key))
      workers.update([], truncated.agents ? 'card.omitted' : 'card.workersNone', lines.map((line) => line.el))
      automations.update(automationLines(its, now), truncated.automations ? 'card.omitted' : 'card.automationNone')
      lastSaid.update(bot.lastSaid === null ? [] : [plain(bot.lastSaid)], 'card.lastSaidNone')
    },
  }
}

const plain = (text: string): Line => ({ text, title: null })

const itemText = ({ number, title }: Item) => `#${number} ${title}`

function doingTexts(count: number, items: readonly Item[]): string[] {
  const listed = items.filter((i) => i.status === 'in_progress').map(itemText)
  return count > listed.length ? [t('item.in_progress', { count }), ...listed, t('card.omitted')] : listed
}

const OPEN_STATUSES = [
  ['needs_you', 'needsYou'], ['in_progress', 'inProgress'], ['waiting', 'waiting'], ['planned', 'planned'],
] as const satisfies readonly (readonly [Item['status'], string])[]

function openItemTexts(counts: BotFacts['bot']['counts'], items: readonly Item[]): string[] {
  return OPEN_STATUSES.flatMap(([status, countKey]) => {
    const listed = status === 'in_progress' ? [] : items.filter((i) => i.status === status).map(itemText)
    return counts[countKey] === 0 ? listed : [t(`item.${status}`, { count: counts[countKey] }), ...listed]
  })
}

function automationLines(automations: readonly Automation[], now: number): Line[] {
  const runs = (a: Automation) => (a.enabled && a.nextRunAt !== null ? a.nextRunAt : Infinity)
  const next = automations.filter((a) => runs(a) < Infinity).sort((a, b) => runs(a) - runs(b))[0]
  const failed = automations.filter((a) => a !== next && a.lastRun === 'failed')
  return [...(next === undefined ? [] : [next]), ...failed].map((a) => ({
    text: [
      a.name,
      ...(a === next ? [runs(a) <= now ? t('card.automationDue') : t('card.automationIn', { duration: duration(runs(a) - now) })] : []),
      ...(a.lastRun === 'failed' ? [t('card.automationFailed')] : []),
    ].join(' · '),
    title: a.lastRun === 'failed' ? ruleText({ kind: 'failed-automation' }) : null,
  }))
}
