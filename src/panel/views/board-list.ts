// The status list: a line for each bot, what needs the person first (docs/design.md 3.3).
import type { Snapshot } from '../../protocol.ts'
import { t, type MessageKey } from '../../shared/i18n/index.ts'
import { element, keyed, setAttribute, setChildren, setText } from '../dom.ts'
import type { BoardFilter, PanelState } from '../store.ts'
import { createAgentLine } from './board-agent.ts'
import { createBotCard } from './board-card.ts'
import { listedBots, type BotFacts } from './board-model.ts'
import { createBotNode, type NodeActions } from './board-node.ts'

export type ListInput = { state: PanelState; now: number; facts: ReadonlyMap<string, BotFacts>; itemsReadAt: number | null }

export type BoardList = { el: HTMLElement; update(input: ListInput): void }

const CARD_ID = 'list-card'

export function createBoardList(document: Document, actions: NodeActions): BoardList {
  const partial = element(document, 'p', { className: 'list-partial' })
  const rows = element(document, 'ul', { className: 'bot-rows', attributes: { role: 'list' } })
  const empty = element(document, 'p', { className: 'note' })
  const el = element(document, 'div', { className: 'bot-list' }, [partial, rows, empty])
  const card = createBotCard(document, CARD_ID, actions)
  const rowOf = keyed(createRow)

  function createRow(botId: string) {
    const node = createBotNode(document, botId, actions)
    const agents = element(document, 'ul', { className: 'bot-agents', attributes: { role: 'list' } })
    const el = element(document, 'li', { className: 'bot-row' }, [node.el, agents])
    const agentOf = keyed((key) => createAgentLine(document, key, actions.navigate))
    return {
      el,
      update(facts: BotFacts, { state, now, itemsReadAt }: ListInput) {
        const selected = state.selectedBotId === botId
        node.update(facts, { now, itemsReadAt, selected, cardId: CARD_ID })
        if (selected) card.update(facts, now)
        setChildren(el, selected ? [node.el, card.el, agents] : [node.el, agents])
        const lines = agentOf(facts.agents.map((a) => a.key))
        for (const [i, agent] of facts.agents.entries()) lines[i].update(agent)
        setChildren(agents, lines.map((line) => line.el))
        agents.hidden = lines.length === 0
      },
    }
  }

  return {
    el,
    update(input) {
      const listed = listedBots(input.facts.values(), input.state.boardFilter)
      const shown = rowOf(listed.map(({ bot }) => bot.id))
      for (const [i, facts] of listed.entries()) shown[i].update(facts, input)
      setChildren(rows, shown.map((row) => row.el))
      setAttribute(rows, 'aria-label', t('board.list'))
      const partialKey = partialKeyOf(input.state.boardFilter, input.state.snapshot?.truncated)
      setText(partial, partialKey === null ? '' : t(partialKey))
      partial.hidden = partialKey === null
      setText(empty, t('list.none'))
      empty.hidden = listed.length > 0 || partialKey !== null
    },
  }
}

function partialKeyOf(filter: BoardFilter, truncated: Snapshot['truncated'] | undefined): MessageKey | null {
  if (filter === null || truncated === undefined) return null
  const automations = filter.kind === 'failed' && truncated.automations
  if (truncated.agents) return automations ? 'list.partialBoth' : 'list.partialAgents'
  return automations ? 'list.partialAutomations' : null
}
