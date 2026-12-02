// The bot board: its tool bar, and the relation graph or the status list (docs/design.md 3.3, 7).
import { createEmptyLayout, type BoardView as ResolvedBoard, type Layout } from '../../board/layout.ts'
import type { Snapshot } from '../../protocol.ts'
import { t } from '../../shared/i18n/index.ts'
import { button, element, setAttribute, setText } from '../dom.ts'
import type { BoardView, PanelState } from '../store.ts'
import { createBoardGraph } from './board-graph.ts'
import { createBoardList } from './board-list.ts'
import { boardViewOf, factsOf, itemsReadAt, rememberLast } from './board-model.ts'
import type { NodeActions } from './board-node.ts'
import { createEditSheet, type EditActions } from './board-sheet.ts'
import { outlineOf } from './board-ops.ts'

/** Without `editing` the board only shows. */
export type BoardActions = NodeActions & { selectView(view: BoardView): void; toggleSecondaryEdges(): void; editing?: EditActions }

export type Board = {
  el: HTMLElement
  update(state: PanelState, now: number): void
  /** A key pressed anywhere in the board's tab. */
  keydown(event: KeyboardEvent): void
}

const NO_EDITING: EditActions = { toggle() {}, edit: () => false, undo() {}, openSheet() {}, closeSheet() {} }

export function createBoard(document: Document, actions: BoardActions): Board {
  const edit = actions.editing ?? NO_EDITING
  const views = (['graph', 'list'] as const).map((view) => ({
    view,
    el: button(document, { className: 'view-button' }, [], () => actions.selectView(view)),
  }))
  const viewSwitch = element(document, 'div', { className: 'view-switch', attributes: { role: 'group' } }, views.map(({ el }) => el))
  const secondary = button(document, { className: 'secondary-toggle' }, [], () => actions.toggleSecondaryEdges())
  const structure = element(document, 'span', { className: 'structure' })
  const toggle = button(document, { className: 'edit-toggle' }, [], () => edit.toggle())
  const tool = (key: 'edit.newGroup' | 'edit.reset' | 'edit.undo' | 'edit.restore', press: () => void) =>
    ({ key, el: button(document, { className: 'edit-tool' }, [], press) })
  const undo = tool('edit.undo', () => edit.undo())
  const restore = tool('edit.restore', () => edit.undo())
  const tools = [
    tool('edit.newGroup', () => edit.openSheet({ kind: 'groupCreate' })),
    tool('edit.reset', () => edit.openSheet({ kind: 'reset' })),
    undo,
    restore,
  ]
  const toolBar = element(document, 'div', { className: 'edit-tools', attributes: { role: 'group' } }, tools.map(({ el }) => el))
  const bar = element(document, 'div', { className: 'board-bar' }, [viewSwitch, secondary, toggle, toolBar, structure])
  const sheet = createEditSheet(document, edit, toggle)
  const graph = createBoardGraph(document, actions, edit)
  const list = createBoardList(document, actions)
  const el = element(document, 'div', { className: 'board' }, [bar, sheet.el, graph.el, list.el])
  const readBoard = rememberLast((snapshot: Snapshot, layout: Layout | null) => ({ view: boardViewOf(snapshot, layout), facts: factsOf(snapshot) }))
  let editing = false
  let sheetOpen = false

  function updateTools({ ui, undoable }: PanelState, editable: boolean) {
    toggle.hidden = actions.editing === undefined || ui.boardView !== 'graph'
    toggle.disabled = !editable
    setText(toggle, t(editing ? 'edit.editing' : 'edit.locked'))
    setAttribute(toggle, 'aria-pressed', String(editing))
    setAttribute(toolBar, 'aria-label', t('edit.tools'))
    toolBar.hidden = !editing
    for (const { key, el } of tools) setText(el, t(key))
    undo.el.hidden = undoable === null
    restore.el.hidden = undoable !== 'reset'
    for (const { el } of [undo, restore]) if (el.hidden && document.activeElement === el) toggle.focus()
  }

  return {
    el,
    update(state, now) {
      const { snapshot, layout, ui } = state
      el.hidden = snapshot === null || snapshot.bots.length === 0
      if (snapshot === null) return
      const { view, facts } = readBoard(snapshot, layout)
      setAttribute(viewSwitch, 'aria-label', t('board.views'))
      for (const button of views) {
        setText(button.el, t(`board.${button.view}`))
        setAttribute(button.el, 'aria-pressed', String(ui.boardView === button.view))
      }
      setText(secondary, t('board.secondary'))
      setAttribute(secondary, 'aria-pressed', String(ui.showSecondaryEdges))
      secondary.hidden = ui.boardView !== 'graph'
      setText(structure, structureText(view, snapshot))
      const editable = layout !== null && !view.readOnly
      editing = state.editing && editable && ui.boardView === 'graph'
      updateTools(state, editable)
      graph.el.hidden = ui.boardView !== 'graph'
      list.el.hidden = ui.boardView !== 'list'
      const shown = { state, now, facts, itemsReadAt: itemsReadAt(snapshot) }
      const editedLayout = layout ?? createEmptyLayout()
      const drawn = ui.boardView === 'graph' ? graph.update({ ...shown, view, layout: editedLayout, bots: snapshot.bots, editing }) : null
      if (ui.boardView === 'list') list.update(shown)
      sheetOpen = editing && state.sheet !== null
      sheet.update({
        sheet: sheetOpen ? state.sheet : null,
        view,
        layout: editedLayout,
        outline: drawn === null ? new Map() : outlineOf(drawn),
        nameOf: (botId) => facts.get(botId)?.bot.name ?? '',
      })
    },
    keydown(event) {
      if (!editing) return
      if (event.key === 'Escape') {
        if (!graph.cancelDrag()) {
          if (!sheetOpen) return
          edit.closeSheet()
        }
      } else if (isUndoKey(event)) edit.undo()
      else return
      event.preventDefault()
    },
  }
}

/** Not in a field, where it takes back what is being written. `code`: while Korean is typed, `key` is another letter. */
function isUndoKey({ ctrlKey, metaKey, altKey, shiftKey, key, code, target }: KeyboardEvent): boolean {
  if (!(ctrlKey || metaKey) || altKey || shiftKey) return false
  return (key.toLowerCase() === 'z' || code === 'KeyZ') && (target as Element | null)?.tagName !== 'INPUT'
}

function structureText({ mode }: ResolvedBoard, { graph, bots }: Snapshot): string {
  const count = bots.length
  return mode === 'auto' ? t('board.structure', { structure: t(`structure.${graph.structure}`), count }) : t('board.count', { count })
}
