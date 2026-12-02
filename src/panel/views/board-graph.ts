// The relation graph: bots placed by layoutBoard, the lines between them behind, and the handles and
// menus of editing (docs/design.md 3.3, 6.4, 7.2).
import type { BoardView, Layout, LayoutOp } from '../../board/layout.ts'
import type { Bot } from '../../protocol.ts'
import { WIDE_NODE_WIDTH, layoutBoard, type BoardLayoutResult, type LayoutSection, type SectionKind } from '../../shared/auto-layout.ts'
import { t } from '../../shared/i18n/index.ts'
import { button, element, keyed, setAttribute, setChildren, setText, svgElement } from '../dom.ts'
import { STRIP_HEIGHT, createPointerDrag, dropAt, hasStrip, botsRefusingDrop, type DragSource, type Drop, type DropScene, type Point } from '../drag.ts'
import type { EditSheet, PanelState } from '../store.ts'
import { createBotCard } from './board-card.ts'
import { rememberLast, type BotFacts } from './board-model.ts'
import { createBotNode, type NodeActions } from './board-node.ts'
import { groupStepOp, outlineOf, stepOp } from './board-ops.ts'
import { SHEET_ID, type EditActions } from './board-sheet.ts'

export type GraphInput = {
  state: PanelState
  now: number
  view: BoardView
  layout: Layout
  bots: readonly Bot[]
  facts: ReadonlyMap<string, BotFacts>
  itemsReadAt: number | null
  editing: boolean
}

export type BoardGraph = {
  el: HTMLElement
  /** What is drawn; null while the graph has no width. */
  update(input: GraphInput): BoardLayoutResult | null
  cancelPress(): boolean
}

const CARD_ID = 'graph-card'
const ARROW_ID = 'edge-arrow'

export function createBoardGraph(document: Document, actions: NodeActions, edit: EditActions): BoardGraph {
  const limited = element(document, 'p', { className: 'graph-limited' })
  const arrow = svgElement(document, 'marker', {
    id: ARROW_ID, class: 'edge-arrow', viewBox: '0 0 6 6', refX: '6', refY: '3', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse',
  }, [svgElement(document, 'path', { d: 'M0 0 L6 3 L0 6 Z' })])
  const lines = svgElement(document, 'g', {})
  const edges = svgElement(document, 'svg', { class: 'edges', 'aria-hidden': 'true' }, [svgElement(document, 'defs', {}, [arrow]), lines])
  const mark = element(document, 'div', { className: 'drop-mark', attributes: { 'aria-hidden': 'true' } })
  const canvas = element(document, 'div', { className: 'graph' })
  const strip = element(document, 'div', { className: 'drop-strip' })
  strip.style.height = `${STRIP_HEIGHT}px`
  const el = element(document, 'div', { className: 'graph-view' }, [limited, canvas, strip])

  const card = createBotCard(document, CARD_ID, actions)
  let cardHeight = 0
  const layout = rememberLast(
    (view: BoardView, bots: readonly Bot[], width: number, panelWidth: number, selectedBotId: string | null, showSecondaryEdges: boolean, cardHeight: number) =>
      layoutBoard(view, bots, {
        width, panelWidth, selectedBotId, showSecondaryEdges, card: selectedBotId === null ? null : { botId: selectedBotId, height: cardHeight },
      }),
  )
  let drawn: BoardLayoutResult | null = null
  let lastInput: GraphInput | null = null
  let scene: DropScene | null = null
  let editing = false
  let openSheet: EditSheet | null = null

  let dragged: { source: DragSource; at: Point } | null = null
  const drag = createPointerDrag<DragSource>({
    enabled: () => editing,
    started: () => undefined,
    moved(source, at) {
      dragged = { source, at }
      drawDrag()
    },
    dropped(source, at) {
      const drop = dropFor(source, at)
      if (drop !== null) edit.edit(drop.op)
    },
    ended() {
      dragged = null
      drawDrag()
    },
    tapped(source) {
      if (source.kind === 'bot') actions.selectBot(source.botId)
    },
  })

  const nodeOf = keyed((botId) => {
    const node = createBotNode(document, botId, actions)
    const tools = createTools({ kind: 'bot', botId }, 'edit.botMenu', { kind: 'bot', botId })
    node.el.append(tools.el)
    moveByKeys(node.el, (step) => scene && stepOp(botId, step, outlineOf(scene.result), scene.view, scene.layout))
    return { ...node, tools }
  })
  const sectionOf = keyed((id) => {
    const title = element(document, 'h3', { className: 'section-title' })
    const tools = createTools({ kind: 'group', groupId: id }, 'edit.groupMenu', { kind: 'group', groupId: id })
    tools.el.className += ' section-tools'
    moveByKeys(tools.el, (step) => scene && groupStepOp(id, step, scene.view))
    return { title, tools, el: element(document, 'div', { className: 'section', attributes: { role: 'group' } }) }
  })

  function createTools(source: DragSource, nameKey: 'edit.botMenu' | 'edit.groupMenu', sheet: EditSheet) {
    const handle = element(document, 'span', { className: 'edit-handle', text: '⠿', attributes: { 'aria-hidden': 'true' } })
    drag.attach(handle, source)
    const name = element(document, 'span', { className: 'visually-hidden' })
    const menu = button(
      document,
      { className: 'edit-menu', attributes: { 'aria-controls': SHEET_ID } },
      [element(document, 'span', { text: '⋯', attributes: { 'aria-hidden': 'true' } }), name],
      () => (isOpen() ? edit.closeSheet() : edit.openSheet(sheet)),
    )
    const idOf = (s: EditSheet) => ('botId' in s ? s.botId : 'groupId' in s ? s.groupId : s.kind)
    const isOpen = () => openSheet !== null && idOf(openSheet) === idOf(sheet)
    const el = element(document, 'div', { className: 'node-tools' }, [handle, menu])
    return {
      el,
      update(named: string) {
        el.hidden = !editing
        setText(name, t(nameKey, { name: named }))
        setAttribute(menu, 'aria-expanded', String(isOpen()))
      },
    }
  }

  function moveByKeys(el: HTMLElement, opFor: (step: -1 | 1) => LayoutOp | null) {
    el.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : null
      if (!editing || !event.altKey || step === null) return
      event.preventDefault()
      const op = opFor(step)
      if (op !== null) edit.edit(op)
    })
  }

  function dropFor(source: DragSource, at: Point): Drop | null {
    if (scene === null) return null
    const { left, top } = canvas.getBoundingClientRect()
    return dropAt(source, { x: at.x - left, y: at.y - top }, scene)
  }

  function drawDrag() {
    const drop = dragged === null ? null : dropFor(dragged.source, dragged.at)
    const box = drop === null || drop.mark.kind === 'strip' ? null : drop.mark
    mark.hidden = box === null
    if (box !== null) {
      setAttribute(mark, 'data-kind', box.kind)
      Object.assign(mark.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` })
    }
    setAttribute(strip, 'data-drop', drop?.mark.kind === 'strip' ? '' : null)
    const refused = dragged === null || scene === null ? null : botsRefusingDrop(dragged.source, scene.view)
    const shown = drawn?.nodes ?? []
    for (const [i, { el }] of nodeOf(shown.map((n) => n.botId)).entries()) {
      const { botId } = shown[i]
      setAttribute(el, 'data-drop-invalid', refused?.has(botId) ? '' : null)
      setAttribute(el, 'data-dragging', dragged?.source.kind === 'bot' && dragged.source.botId === botId ? '' : null)
    }
  }

  function place(result: BoardLayoutResult) {
    if (result === drawn) return
    drawn = result
    setAttribute(canvas, 'data-layout', result.layout)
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
    const focused = canvas.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
    for (const [i, section] of result.sections.entries()) {
      const { title, tools, el } = sections[i]
      title.id = `section-${section.id}`
      title.style.top = `${section.y}px`
      title.hidden = section.headerHeight === 0
      tools.el.style.top = `${section.y}px`
      setAttribute(el, 'aria-labelledby', title.hidden ? null : title.id)
      setChildren(el, [
        title,
        ...(section.kind === 'group' ? [tools.el] : []),
        ...section.nodes.flatMap((n) => [elOf.get(n.botId)!, ...(n.botId === result.card?.botId ? [card.el] : [])]),
      ])
    }
    setChildren(canvas, [edges, ...sections.map(({ el }) => el), mark])
    if (focused !== null && document.activeElement !== focused && canvas.contains(focused)) focused.focus()
    if (result.card !== null) {
      Object.assign(card.el.style, { left: `${result.card.x}px`, top: `${result.card.y}px`, width: `${result.card.width}px` })
    }
    lines.replaceChildren(
      ...result.primaryEdges.map(({ d }) => svgElement(document, 'path', { class: 'edge edge-primary', d })),
      ...result.secondaryEdges.map(({ d, mutual }) => svgElement(document, 'path', {
        class: 'edge edge-secondary', d, 'marker-end': `url(#${ARROW_ID})`, ...(mutual ? { 'marker-start': `url(#${ARROW_ID})` } : {}),
      })),
    )
  }

  function describe(result: BoardLayoutResult, { state, now, facts, itemsReadAt }: GraphInput) {
    const nameOf = (botId: string) => facts.get(botId)?.bot.name ?? ''
    const parentOf = new Map(result.primaryEdges.map((e) => [e.to, e.from]))
    const suggestedParentOf = new Map(result.sections.flatMap((s) => s.unplaced.map((u) => [u.botId, u.suggestedParent])))
    const nodes = nodeOf(result.nodes.map((n) => n.botId))
    for (const [i, { botId, partner }] of result.nodes.entries()) {
      const its = facts.get(botId)
      if (its === undefined) continue
      const parent = parentOf.get(botId)
      const relation = [
        ...(parent === undefined ? [] : [t('node.parent', { name: nameOf(parent) })]),
        ...(partner === null ? [] : [t('node.partner', { name: nameOf(partner) })]),
      ].join(', ')
      const suggested = suggestedParentOf.get(botId) ?? null
      const suggestion = suggested === null ? undefined : t('node.suggestedParent', { name: nameOf(suggested) })
      nodes[i].update(its, { now, itemsReadAt, selected: botId === state.selectedBotId, editing, cardId: CARD_ID, relation, suggestion })
      nodes[i].tools.update(its.bot.name)
    }
    const sections = sectionOf(result.sections.map((s) => s.id))
    for (const [i, section] of result.sections.entries()) {
      setText(sections[i].title, sectionTitle(section))
      sections[i].tools.update(section.title)
    }
    for (const [i, { from, to }] of result.secondaryEdges.entries()) {
      const line = lines.children[result.primaryEdges.length + i]
      setAttribute(line, 'data-selected', from === state.selectedBotId || to === state.selectedBotId ? '' : null)
    }
    setText(limited, t('graph.limited', { count: result.secondaryEdgesHiddenCount }))
    limited.hidden = result.secondaryEdgesHiddenCount === 0
    setText(strip, t('edit.strip'))
    strip.hidden = !editing || !hasStrip(result)
    setAttribute(canvas, 'data-editing', editing ? '' : null)
  }

  function update(input: GraphInput): BoardLayoutResult | null {
    lastInput = input
    const { state, now, view, bots, facts } = input
    editing = input.editing
    openSheet = state.sheet
    if (!editing) drag.cancel()
    const width = canvas.clientWidth
    if (width === 0) return null
    const { selectedBotId } = state
    const selected = selectedBotId === null ? undefined : facts.get(selectedBotId)
    if (selected !== undefined) card.update(selected, now)
    const placeWithCard = () => {
      const result = layout(view, bots, width, panelWidthOf(document) || width, selectedBotId, state.ui.showSecondaryEdges, cardHeight)
      place(result)
      return result
    }
    let result = placeWithCard()
    // Only a card that stands in the page at its width has a height, so it is placed first and measured then.
    if (result.card !== null && card.el.offsetHeight !== cardHeight) {
      cardHeight = card.el.offsetHeight
      result = placeWithCard()
    }
    drag.cancelIfLost()
    scene = { result, view, layout: input.layout }
    describe(result, input)
    drawDrag()
    return result
  }

  // The window tells of a frame that gets wider or narrower, but not of a scrollbar that comes or goes in it.
  const view = document.defaultView
  if (view !== null) {
    new view.ResizeObserver(() => view.requestAnimationFrame(() => {
      if (lastInput !== null && canvas.clientWidth !== drawn?.width) update(lastInput)
    })).observe(canvas)
  }

  return { el, update, cancelPress: () => drag.cancel() }
}

/** With its scrollbar, which comes and goes with the arrangement this decides. */
function panelWidthOf(document: Document): number {
  return document.defaultView?.innerWidth || document.documentElement.clientWidth
}

const SECTION_TITLES = {
  ungrouped: 'section.ungrouped', isolated: 'section.isolated', unplaced: 'section.unplaced',
} as const satisfies Record<Exclude<SectionKind, 'group'>, string>

function sectionTitle({ kind, title: name, collapsed, botCount: count }: LayoutSection): string {
  return kind === 'group' ? t(collapsed ? 'section.groupFolded' : 'section.group', { name, count }) : t(SECTION_TITLES[kind], { count })
}
