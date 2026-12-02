// The relation graph: bots placed by layoutNarrow, the lines between them behind (docs/design.md 3.3, 6.4).
import type { BoardView } from '../../board/layout.ts'
import type { Bot } from '../../protocol.ts'
import { WIDE_NODE_WIDTH, layoutNarrow, type LayoutSection, type NarrowLayoutOptions, type NarrowLayoutResult, type SectionKind } from '../../shared/auto-layout.ts'
import { t } from '../../shared/i18n/index.ts'
import { element, keyed, setAttribute, setChildren, setText, svgElement } from '../dom.ts'
import type { PanelState } from '../store.ts'
import type { BotFacts } from './board-model.ts'
import { createBotNode, type NodeActions } from './board-node.ts'

export type GraphInput = {
  state: PanelState
  now: number
  view: BoardView
  bots: readonly Bot[]
  facts: ReadonlyMap<string, BotFacts>
  itemsReadAt: number | null
}

export type BoardGraph = { el: HTMLElement; update(input: GraphInput): void }

const CARD_ID = 'graph-card'
const ARROW_ID = 'edge-arrow'

export function createBoardGraph(document: Document, actions: NodeActions): BoardGraph {
  const limited = element(document, 'p', { className: 'graph-limited' })
  const arrow = svgElement(document, 'marker', {
    id: ARROW_ID, class: 'edge-arrow', viewBox: '0 0 6 6', refX: '6', refY: '3', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse',
  }, [svgElement(document, 'path', { d: 'M0 0 L6 3 L0 6 Z' })])
  const lines = svgElement(document, 'g', {})
  const edges = svgElement(document, 'svg', { class: 'edges', 'aria-hidden': 'true' }, [svgElement(document, 'defs', {}, [arrow]), lines])
  const canvas = element(document, 'div', { className: 'graph' })
  const el = element(document, 'div', { className: 'graph-view' }, [limited, canvas])

  const nodeOf = keyed((botId) => createBotNode(document, botId, actions))
  const sectionOf = keyed(() => {
    const title = element(document, 'h3', { className: 'section-title' })
    return { title, el: element(document, 'div', { className: 'section', attributes: { role: 'group' } }) }
  })
  const layout = remembered(layoutNarrow)
  let drawn: NarrowLayoutResult | null = null

  function place(result: NarrowLayoutResult) {
    if (result === drawn) return
    drawn = result
    canvas.style.height = `${result.height}px`
    edges.setAttribute('width', String(result.width))
    edges.setAttribute('height', String(result.height))
    const nodes = nodeOf(result.nodes.map((n) => n.botId))
    for (const [i, { x, y, width, height }] of result.nodes.entries()) {
      const { style } = nodes[i].el
      Object.assign(style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
      setAttribute(nodes[i].el, 'data-narrow', width < WIDE_NODE_WIDTH ? '' : null)
    }
    const elOf = new Map(result.nodes.map((n, i) => [n.botId, nodes[i].el]))
    const sections = sectionOf(result.sections.map((s) => s.id))
    for (const [i, section] of result.sections.entries()) {
      const { title, el } = sections[i]
      title.id = `section-${section.id}`
      title.style.top = `${section.y}px`
      title.hidden = section.headerHeight === 0
      setAttribute(el, 'aria-labelledby', title.hidden ? null : title.id)
      setChildren(el, [title, ...section.nodes.map((n) => elOf.get(n.botId)!)])
    }
    setChildren(canvas, [edges, ...sections.map(({ el }) => el)])
    lines.replaceChildren(
      ...result.primaryEdges.map(({ d }) => svgElement(document, 'path', { class: 'edge edge-primary', d })),
      ...result.secondaryEdges.map(({ d, mutual }) => svgElement(document, 'path', {
        class: 'edge edge-secondary', d, 'marker-end': `url(#${ARROW_ID})`, ...(mutual ? { 'marker-start': `url(#${ARROW_ID})` } : {}),
      })),
    )
  }

  function describe(result: NarrowLayoutResult, { state, now, facts, itemsReadAt }: GraphInput) {
    const nameOf = (botId: string) => facts.get(botId)?.bot.name ?? ''
    const parentOf = new Map(result.primaryEdges.map((e) => [e.to, e.from]))
    const partnerOf = new Map(result.secondaryEdges.filter((e) => e.inlinePair && e.mutual).flatMap((e) => [[e.from, e.to], [e.to, e.from]]))
    const nodes = nodeOf(result.nodes.map((n) => n.botId))
    for (const [i, { botId }] of result.nodes.entries()) {
      const its = facts.get(botId)
      if (its === undefined) continue
      const [parent, partner] = [parentOf.get(botId), partnerOf.get(botId)]
      const relation = [
        ...(parent === undefined ? [] : [t('node.parent', { name: nameOf(parent) })]),
        ...(partner === undefined ? [] : [t('node.partner', { name: nameOf(partner) })]),
      ].join(', ')
      nodes[i].update(its, { now, itemsReadAt, selected: botId === state.selectedBotId, cardId: CARD_ID, relation, suggestion: suggestionOf(result, botId, nameOf) })
    }
    const sections = sectionOf(result.sections.map((s) => s.id))
    for (const [i, section] of result.sections.entries()) setText(sections[i].title, sectionTitle(section))
    for (const [i, { from, to }] of result.secondaryEdges.entries()) {
      const line = lines.children[result.primaryEdges.length + i]
      setAttribute(line, 'data-selected', from === state.selectedBotId || to === state.selectedBotId ? '' : null)
    }
    setText(limited, t('graph.limited', { count: result.secondaryEdgesHiddenCount }))
    limited.hidden = result.secondaryEdgesHiddenCount === 0
  }

  return {
    el,
    update(input) {
      const { state, view, bots } = input
      const width = canvas.clientWidth
      if (width === 0) return
      const options: NarrowLayoutOptions = { width, selectedBotId: state.selectedBotId, showSecondaryEdges: state.ui.showSecondaryEdges }
      const result = layout(view, bots, options)
      place(result)
      describe(result, input)
    },
  }
}

function suggestionOf(result: NarrowLayoutResult, botId: string, nameOf: (botId: string) => string): string | undefined {
  const parent = result.sections.flatMap((s) => s.unplaced).find((u) => u.botId === botId)?.suggestedParent ?? null
  return parent === null ? undefined : t('node.suggestedParent', { name: nameOf(parent) })
}

const SECTION_TITLES = {
  ungrouped: 'section.ungrouped', isolated: 'section.isolated', unplaced: 'section.unplaced',
} as const satisfies Record<Exclude<SectionKind, 'group'>, string>

function sectionTitle({ kind, title: name, collapsed, botCount: count }: LayoutSection): string {
  return kind === 'group' ? t(collapsed ? 'section.groupFolded' : 'section.group', { name, count }) : t(SECTION_TITLES[kind], { count })
}

/** The last result again, as long as the board, the bots and every option are the same. */
function remembered(layout: typeof layoutNarrow): (view: BoardView, bots: readonly Bot[], options: NarrowLayoutOptions) => NarrowLayoutResult {
  let last: { view: BoardView; bots: readonly Bot[]; key: string; result: NarrowLayoutResult } | null = null
  return (view, bots, options) => {
    const key = JSON.stringify(options)
    if (last === null || last.view !== view || last.bots !== bots || last.key !== key) {
      last = { view, bots, key, result: layout(view, bots, options) }
    }
    return last.result
  }
}
