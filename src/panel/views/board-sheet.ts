// The one menu or form of board editing, above the graph (docs/design.md 7.2 to 7.4). It stands in the
// panel: a frame has no prompt or confirm window.
import type { BoardGroupView, BoardView, Layout, LayoutOp } from '../../board/layout.ts'
import { t } from '../../shared/i18n/index.ts'
import { button, element, keyed, setAttribute, setChildren, setText } from '../dom.ts'
import type { EditSheet } from '../store.ts'
import { groupStepOp, isUnplaced, parentsFor, slotOp, stepOp, type Outline, type Slot } from './board-ops.ts'

export type EditActions = {
  toggle(): void
  /** False when the edit is not possible. */
  edit(op: LayoutOp): boolean
  undo(): void
  openSheet(sheet: EditSheet): void
  closeSheet(): void
}

export type SheetInput = {
  sheet: EditSheet | null
  view: BoardView
  layout: Layout
  outline: Outline
  nameOf(botId: string): string
}

export type Sheet = { el: HTMLElement; update(input: SheetInput): void }

export const SHEET_ID = 'edit-sheet'

/** `run` is null while it is not possible. */
type Item = { key: string; text: string; run: (() => void) | null }

export function createEditSheet(document: Document, actions: EditActions, focusFallback: HTMLElement): Sheet {
  const title = element(document, 'p', { className: 'sheet-title', id: `${SHEET_ID}-title` })
  const name = element(document, 'input', { className: 'sheet-input', attributes: { type: 'text', autocomplete: 'off' } })
  const rule = element(document, 'p', { className: 'sheet-rule', id: `${SHEET_ID}-rule`, attributes: { role: 'alert' } })
  const list = element(document, 'div', { className: 'sheet-items' })
  const close = button(document, { className: 'sheet-close' }, [], () => actions.closeSheet())
  const el = element(
    document, 'div',
    { className: 'edit-sheet', id: SHEET_ID, attributes: { role: 'group', 'aria-labelledby': title.id } },
    [title, name, rule, list, close],
  )
  el.hidden = true
  const runs = new Map<string, Item['run']>()
  const itemOf = keyed((key) => button(document, { className: 'sheet-item' }, [], () => runs.get(key)?.()))
  let open: EditSheet | null = null
  let opener: HTMLElement | null = null

  name.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    runs.get('submit')?.()
  })

  function editThenClose(op: LayoutOp): boolean {
    const done = actions.edit(op)
    if (done) actions.closeSheet()
    return done
  }

  function submitName(op: LayoutOp) {
    if (editThenClose(op)) return
    rule.hidden = false
    setAttribute(name, 'aria-describedby', rule.id)
  }

  function show(sheet: EditSheet, input: SheetInput) {
    const items = itemsOf(sheet, input)
    const buttons = itemOf(items.map((item) => item.key))
    runs.clear()
    for (const [i, { key, text, run }] of items.entries()) {
      runs.set(key, run)
      setText(buttons[i], text)
      // Off but not disabled: a disabled button loses the focus that stands on it.
      setAttribute(buttons[i], 'aria-disabled', run === null ? 'true' : null)
    }
    setChildren(list, buttons)
    setText(title, titleOf(sheet, input))
    setText(rule, t('sheet.nameRule'))
    setAttribute(name, 'aria-label', t('sheet.name'))
    setText(close, t('sheet.cancel'))
  }

  function itemsOf(sheet: EditSheet, { view, layout, outline, nameOf }: SheetInput): Item[] {
    const opened = (next: EditSheet) => () => actions.openSheet(next)
    const step = (op: LayoutOp | null) => op && (() => void actions.edit(op))
    const choose = (op: LayoutOp) => () => void editThenClose(op)
    const groupChoices = (botId: string): Item[] => {
      const to = (key: string, text: string, groupId: string | null): Item =>
        ({ key, text, run: choose(slotOp(botId, { parentId: null, groupId }, view, layout)) })
      return [...view.groups.map((g) => to(g.id, g.name, g.id)), to('none', t('sheet.noGroup'), null)]
    }
    const parentChoices = (botId: string, textOf: (name: string) => string): Item[] =>
      parentsFor(view, botId).map((parentId) => {
        const slot: Slot = { parentId, groupId: null }
        return { key: parentId, text: textOf(nameOf(parentId)), run: choose(slotOp(botId, slot, view, layout)) }
      })

    switch (sheet.kind) {
      case 'bot': {
        const { botId } = sheet
        if (isUnplaced(view, botId)) return [{ key: 'place', text: t('sheet.place'), run: opened({ kind: 'botPlace', botId }) }]
        const isRoot = (outline.get(botId)?.parentId ?? null) === null
        return [
          { key: 'parent', text: t('sheet.setParent'), run: opened({ kind: 'botParent', botId }) },
          { key: 'group', text: t('sheet.setGroup'), run: opened({ kind: 'botGroup', botId }) },
          { key: 'up', text: t('sheet.up'), run: step(stepOp(botId, -1, outline, view, layout)) },
          { key: 'down', text: t('sheet.down'), run: step(stepOp(botId, 1, outline, view, layout)) },
          { key: 'root', text: t('sheet.toRoot'), run: isRoot ? null : choose({ kind: 'setParent', botId, parentId: null }) },
        ]
      }
      case 'botParent':
        return parentChoices(sheet.botId, (parent) => parent)
      case 'botGroup':
        return groupChoices(sheet.botId)
      case 'botPlace':
        return [...groupChoices(sheet.botId), ...parentChoices(sheet.botId, (parent) => t('sheet.placeUnder', { name: parent }))]
      case 'group': {
        const { groupId } = sheet
        const collapsed = groupIn(view, groupId)?.collapsed ?? false
        return [
          { key: 'rename', text: t('sheet.rename'), run: opened({ kind: 'groupRename', groupId }) },
          { key: 'delete', text: t('sheet.delete'), run: choose({ kind: 'groupDelete', groupId }) },
          { key: 'fold', text: t(collapsed ? 'sheet.unfold' : 'sheet.fold'), run: choose({ kind: 'groupCollapse', groupId, collapsed: !collapsed }) },
          { key: 'up', text: t('sheet.up'), run: step(groupStepOp(groupId, -1, view)) },
          { key: 'down', text: t('sheet.down'), run: step(groupStepOp(groupId, 1, view)) },
        ]
      }
      case 'groupCreate':
        return [{ key: 'submit', text: t('sheet.create'), run: () => submitName({ kind: 'groupCreate', name: name.value }) }]
      case 'groupRename': {
        const { groupId } = sheet
        return [{ key: 'submit', text: t('sheet.save'), run: () => submitName({ kind: 'groupRename', groupId, name: name.value }) }]
      }
      case 'reset':
        return [{ key: 'reset', text: t('sheet.resetNow'), run: choose({ kind: 'reset' }) }]
    }
  }

  function focusFirst() {
    const first = name.hidden ? (list.children[0] as HTMLElement | undefined) : name
    ;(first ?? close).focus()
  }

  return {
    el,
    update(input) {
      const { sheet } = input
      if (sheet === open) {
        if (sheet !== null) show(sheet, input)
        return
      }
      const last = open
      open = sheet
      if (sheet === null) {
        const hadFocus = el.contains(document.activeElement)
        el.hidden = true
        if (hadFocus) (opener?.isConnected ? opener : focusFallback).focus()
        return
      }
      if (last === null) opener = document.activeElement as HTMLElement | null
      el.hidden = false
      name.hidden = sheet.kind !== 'groupCreate' && sheet.kind !== 'groupRename'
      name.value = sheet.kind === 'groupRename' ? (groupIn(input.view, sheet.groupId)?.name ?? '') : ''
      rule.hidden = true
      setAttribute(name, 'aria-describedby', null)
      show(sheet, input)
      focusFirst()
    },
  }
}

function groupIn({ groups }: BoardView, groupId: string): BoardGroupView | undefined {
  return groups.find((g) => g.id === groupId)
}

function titleOf(sheet: EditSheet, { view, nameOf }: SheetInput): string {
  switch (sheet.kind) {
    case 'bot':
    case 'botParent':
    case 'botGroup':
    case 'botPlace':
      return t(`sheet.${sheet.kind}Title`, { name: nameOf(sheet.botId) })
    case 'group':
    case 'groupRename':
      return t(`sheet.${sheet.kind}Title`, { name: groupIn(view, sheet.groupId)?.name ?? '' })
    case 'groupCreate':
    case 'reset':
      return t(`sheet.${sheet.kind}Title`)
  }
}
