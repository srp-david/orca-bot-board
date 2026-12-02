// The bot board: its tool bar, and the relation graph or the status list (docs/design.md 3.3).
import type { BoardView as ResolvedBoard, Layout } from '../../board/layout.ts'
import type { Snapshot } from '../../protocol.ts'
import { t } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import type { BoardView, PanelState } from '../store.ts'
import { createBoardGraph } from './board-graph.ts'
import { createBoardList } from './board-list.ts'
import { boardViewOf, factsOf, itemsReadAt, type BotFacts } from './board-model.ts'
import type { NodeActions } from './board-node.ts'

export type BoardActions = NodeActions & { selectView(view: BoardView): void; toggleSecondaryEdges(): void }

export type Board = { el: HTMLElement; update(state: PanelState, now: number): void }

export function createBoard(document: Document, actions: BoardActions): Board {
  const views = (['graph', 'list'] as const).map((view) => ({
    view,
    el: button(document, { className: 'view-button' }, [], () => actions.selectView(view)),
  }))
  const viewSwitch = element(document, 'div', { className: 'view-switch', attributes: { role: 'group' } }, views.map(({ el }) => el))
  const secondary = button(document, { className: 'secondary-toggle' }, [], () => actions.toggleSecondaryEdges())
  const structure = element(document, 'span', { className: 'structure' })
  const bar = element(document, 'div', { className: 'board-bar' }, [viewSwitch, secondary, structure])
  const graph = createBoardGraph(document, actions)
  const list = createBoardList(document, actions)
  const el = element(document, 'div', { className: 'board' }, [bar, graph.el, list.el])
  const read = remembered()

  return {
    el,
    update(state, now) {
      const { snapshot, layout, ui } = state
      el.hidden = snapshot === null || snapshot.bots.length === 0
      if (snapshot === null) return
      const { view, facts } = read(snapshot, layout)
      setAttribute(viewSwitch, 'aria-label', t('board.views'))
      for (const button of views) {
        setText(button.el, t(`board.${button.view}`))
        setAttribute(button.el, 'aria-pressed', String(ui.boardView === button.view))
      }
      setText(secondary, t('board.secondary'))
      setAttribute(secondary, 'aria-pressed', String(ui.showSecondaryEdges))
      secondary.hidden = ui.boardView !== 'graph'
      setText(structure, structureText(view, snapshot))
      graph.el.hidden = ui.boardView !== 'graph'
      list.el.hidden = ui.boardView !== 'list'
      const shown = { state, now, facts, itemsReadAt: itemsReadAt(snapshot) }
      if (ui.boardView === 'graph') graph.update({ ...shown, view, bots: snapshot.bots })
      else list.update(shown)
    },
  }
}

function structureText({ mode }: ResolvedBoard, { graph, bots }: Snapshot): string {
  const count = bots.length
  return mode === 'auto' ? t('board.structure', { structure: t(`structure.${graph.structure}`), count }) : t('board.count', { count })
}

function remembered(): (snapshot: Snapshot, layout: Layout | null) => { view: ResolvedBoard; facts: Map<string, BotFacts> } {
  let last: { snapshot: Snapshot; layout: Layout | null; read: { view: ResolvedBoard; facts: Map<string, BotFacts> } } | null = null
  return (snapshot, layout) => {
    if (last === null || last.snapshot !== snapshot || last.layout !== layout) {
      last = { snapshot, layout, read: { view: boardViewOf(snapshot, layout), facts: factsOf(snapshot) } }
    }
    return last.read
  }
}
