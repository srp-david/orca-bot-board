// Editing the board: the lock, drags, menus, forms and keys (docs/design.md 7.1 to 7.4).
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { applyEdit, createEmptyLayout, type Layout, type LayoutBot, type LayoutOp } from '../src/board/layout.ts'
import type { Snapshot } from '../src/protocol.ts'
import { STRIP_HEIGHT } from '../src/panel/drag.ts'
import { initialState, reduce, type PanelEvent, type PanelState } from '../src/panel/store.ts'
import { boardViewOf, editContextOf } from '../src/panel/views/board-model.ts'
import { createTabPanels } from '../src/panel/views/tab-panels.ts'
import { layoutBoard, layoutNarrow } from '../src/shared/auto-layout.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { FakeDocument, asDocument, asFake, STRUCTURES, demoBoard, noDecisions, type FakeElement } from './panel-fakes.ts'

afterEach(() => setLanguage('ko'))

const { snapshot, id } = demoBoard('hub')
const UNPLACED = 'bot-e'

const at = (order: number, change: Partial<LayoutBot> = {}): LayoutBot => ({ parent: null, group: null, order, lastSeenAt: 0, ...change })

function manual(): Layout {
  return {
    schema: 1, rev: 4, updatedAt: 0, mode: 'manual', locked: false,
    groups: [{ id: 'g-1', name: '운영', collapsed: false }, { id: 'g-2', name: '보관', collapsed: true }],
    bots: {
      [id('hub')]: at(0, { group: 'g-1' }), [id('bot-a')]: at(0, { parent: id('hub') }), [id('bot-b')]: at(1, { parent: id('hub') }),
      [id('bot-c')]: at(0, { group: 'g-2' }), [id('bot-d')]: at(0),
    },
  }
}

function open({ layout = manual() as Layout | null, editing = true, events = [] as PanelEvent[], editable = true, width = 300, padding = 0 } = {}) {
  const document = new FakeDocument()
  Object.assign(document, { graphLeft: 10, graphTop: 100, width, padding })
  const ops: LayoutOp[] = []
  const selected: string[] = []
  const visits: unknown[] = []
  let undos = 0
  let state: PanelState = [
    { type: 'snapshot.received', snapshot, at: snapshot.builtAt } as PanelEvent,
    { type: 'tab.selected', tab: 'board' } as PanelEvent,
    ...(layout === null ? [] : [{ type: 'layout.received', layout } as PanelEvent]),
    ...events,
  ].reduce(reduce, initialState())
  const dispatch = (event: PanelEvent) => {
    state = reduce(state, event)
    panels.update(state, snapshot.builtAt)
  }
  const panels = createTabPanels(asDocument(document), {
    clearFilter: () => undefined,
    selectView: (view) => dispatch({ type: 'boardView.selected', view }),
    toggleSecondaryEdges: () => undefined,
    selectBot: (botId) => {
      selected.push(botId)
      dispatch({ type: 'bot.selected', botId })
    },
    navigate: (target) => void visits.push(target),
    ...(editable ? {
      editing: {
        toggle: () => dispatch({ type: 'editing.toggled' }),
        openSheet: (sheet) => dispatch({ type: 'sheet.opened', sheet }),
        closeSheet: () => dispatch({ type: 'sheet.closed' }),
        undo: () => void undos++,
        edit: (op) => {
          const res = applyEdit(state.layout!, op, editContextOf(snapshot, 0))
          if (!res.ok) return false
          ops.push(op)
          dispatch({ type: 'layout.received', layout: res.layout })
          return true
        },
      },
    } : {}),
  }, noDecisions(document))
  const root = document.body
  root.append(...panels.els.map(asFake))
  panels.update(state, snapshot.builtAt)
  const toggle = () => root.byClass('edit-toggle')[0]
  if (editing) toggle().click()
  const shown = (className: string) => root.byClass(className).filter((n) => n.shown())
  const node = (name: string) => shown('bot-node').find((n) => n.getAttribute('data-bot-id') === id(name))!
  const result = () => layoutBoard(boardViewOf(snapshot, state.layout), snapshot.bots, { width: document.width - 2 * padding, panelWidth: document.width })
  return {
    document, root, ops, selected, visits, toggle, shown, node, dispatch, result,
    state: () => state,
    undos: () => undos,
    board: () => root.byRole('tabpanel').find((n) => n.id === 'panel-board')!,
    tools: () => shown('edit-tool').map((n) => n.accessibleName()),
    sheet: () => shown('edit-sheet')[0] ?? null,
    items: () => shown('edit-sheet').flatMap((s) => s.byClass('sheet-item')).filter((n) => n.shown()).map((n) => n.accessibleName()),
    item: (name: string) => shown('edit-sheet')[0].onlyButton(name),
    menu: (name: string) => node(name).byClass('edit-menu')[0],
    handle: (name: string) => node(name).byClass('edit-handle')[0],
    groupTools: (name: string) => shown('section-tools').find((n) => n.accessibleName().includes(name))!,
    headings: () => shown('section-title').map((h) => h.visibleText()),
    input: () => shown('sheet-input')[0],
    mark: () => shown('drop-mark')[0] ?? null,
    strip: () => shown('drop-strip')[0] ?? null,
    point: (name: string, down = 0.5) => {
      const n = result().nodes.find((one) => one.botId === id(name))!
      return { clientX: 10 + n.x + n.width / 2, clientY: 100 + n.y + n.height * down }
    },
    beside: (name: string, along: number) => {
      const n = result().nodes.find((one) => one.botId === id(name))!
      return { clientX: 10 + n.x + n.width * along, clientY: 100 + n.y + n.height / 2 }
    },
    head: (sectionId: string) => ({ clientX: 50, clientY: 100 + result().sections.find((s) => s.id === sectionId)!.y + 10 }),
  }
}

type Opened = ReturnType<typeof open>
type ClientPoint = { clientX: number; clientY: number }

const MOUSE = { pointerId: 1, pointerType: 'mouse', button: 0 }

function dragFrom(handle: FakeElement) {
  handle.fire('pointerdown', { ...MOUSE, clientX: 0, clientY: 0 })
  return {
    to: (point: ClientPoint) => void handle.fire('pointermove', { ...MOUSE, button: -1, ...point }),
    up: (point: ClientPoint) => void handle.fire('pointerup', { ...MOUSE, ...point }),
    lose: () => void handle.fire('pointercancel', MOUSE),
  }
}

const refusedNames = (p: Opened) =>
  p.shown('bot-node').filter((n) => n.getAttribute('data-drop-invalid') !== null).map((n) => n.byClass('bot-name')[0].visibleText()).sort()

test('the board opens locked, also when the stored lock is open: no handles, no menus, no editing tools', () => {
  const p = open({ editing: false })
  assert.equal(p.state().layout?.locked, false)
  assert.deepEqual([p.toggle().accessibleName(), p.toggle().getAttribute('aria-pressed')], ['편집 🔒', 'false'])
  assert.deepEqual([p.shown('edit-handle'), p.shown('edit-menu'), p.tools()], [[], [], []])
  assert.equal(p.shown('bot-home').length, p.shown('bot-node').length)
})

test('while locked a handle starts no drag and the editing keys do nothing', () => {
  const p = open({ editing: false })
  const drag = dragFrom(p.handle('bot-d'))
  drag.to(p.point('bot-a'))
  drag.up(p.point('bot-a'))
  p.node('bot-b').fire('keydown', { key: 'ArrowUp', altKey: true })
  p.board().fire('keydown', { key: 'z', ctrlKey: true })
  assert.deepEqual([p.ops, p.mark(), p.undos(), p.selected], [[], null, 0, []])
})

test('editing shows the handles, the menus and the tools; locking again hides them', () => {
  const p = open()
  assert.deepEqual([p.toggle().accessibleName(), p.toggle().getAttribute('aria-pressed')], ['편집 중', 'true'])
  assert.equal(p.shown('edit-handle').length, p.shown('bot-node').length + 2, 'one for each bot and each group')
  assert.equal(p.shown('edit-menu').length, p.shown('edit-handle').length)
  assert.deepEqual(p.tools(), ['그룹 +', '자동 추론으로 초기화'])
  p.menu('hub').click()
  p.toggle().click()
  assert.deepEqual([p.shown('edit-handle'), p.tools(), p.sheet()], [[], [], null])
})

test('while editing pressing a bot selects it, and there is no way to leave by it', () => {
  const p = open()
  p.node('bot-a').byClass('bot-main')[0].click()
  assert.deepEqual([p.selected, p.visits, p.shown('bot-home')], [[id('bot-a')], [], []])
})

test('a layout of a newer schema, or one not read yet, cannot be edited', () => {
  for (const layout of [{ ...manual(), schema: 2 }, null]) {
    const p = open({ layout, editing: false })
    assert.equal(p.toggle().disabled, true)
  }
  const p = open()
  p.dispatch({ type: 'layout.received', layout: { ...manual(), schema: 2 } })
  assert.deepEqual([p.shown('edit-handle'), p.tools(), p.toggle().accessibleName()], [[], [], '편집 🔒'])
})

test('the status list has no editing', () => {
  const p = open()
  p.menu('hub').click()
  p.dispatch({ type: 'boardView.selected', view: 'list' })
  assert.deepEqual([p.shown('edit-handle'), p.shown('edit-toggle'), p.tools(), p.sheet()], [[], [], [], null])
})

test('a board without editing only shows', () => {
  assert.deepEqual(open({ editable: false, editing: false }).shown('edit-toggle'), [])
})

test('dragging a bot asks for nothing until it is dropped, and then for one edit, with what is under it', () => {
  const p = open()
  const drag = dragFrom(p.handle('hub'))
  for (const name of ['bot-a', 'bot-d', 'bot-e', 'bot-d']) drag.to(p.point(name))
  assert.deepEqual(p.ops, [])
  assert.ok(p.node('hub').getAttribute('data-dragging') !== null)
  drag.up(p.point('bot-d'))
  assert.deepEqual(p.ops, [{ kind: 'setParent', botId: id('hub'), parentId: id('bot-d') }])
  assert.equal(p.node('hub').getAttribute('data-dragging'), null)
  const view = boardViewOf(snapshot, p.state().layout)
  assert.deepEqual(view.ungrouped, [
    { botId: id('bot-d'), children: [{ botId: id('hub'), children: ['bot-a', 'bot-b'].map((name) => ({ botId: id(name), children: [] })) }] },
  ])
})

test('a bot with others under it takes them to another group and to no group', () => {
  for (const [section, groupId] of [['g-2', 'g-2'], ['ungrouped', null]] as const) {
    const p = open()
    const drag = dragFrom(p.handle('hub'))
    drag.to(p.head(section))
    drag.up(p.head(section))
    assert.deepEqual(p.ops, [{ kind: 'setGroup', botId: id('hub'), groupId }])
    const { groups, ungrouped } = boardViewOf(snapshot, p.state().layout)
    const roots = groupId === null ? ungrouped : groups[1].roots
    assert.deepEqual(roots.find((r) => r.botId === id('hub'))?.children.map((c) => c.botId), ['bot-a', 'bot-b'].map(id))
  }
})

test('while dragging, where it cannot go is dim, and where it would go is marked', () => {
  const p = open()
  assert.deepEqual([refusedNames(p), p.mark()], [[], null])
  const drag = dragFrom(p.handle('hub'))
  drag.to(p.point('bot-d'))
  assert.deepEqual(refusedNames(p), ['bot-a', 'bot-b', 'bot-e', 'hub'])
  assert.equal(p.mark()!.getAttribute('data-kind'), 'box')
  assert.equal(p.mark()!.style.top, p.node('bot-d').style.top)
  drag.to(p.point('bot-d', 0.05))
  assert.equal(p.mark()!.getAttribute('data-kind'), 'line')
  drag.to(p.point('bot-a'))
  assert.equal(p.mark(), null, 'under itself')
  drag.up(p.point('bot-a'))
  assert.deepEqual([p.ops, refusedNames(p), p.mark()], [[], [], null])
})

test('a drop in a gap, of an unplaced bot, and of a group, each ask for their edit', () => {
  for (const [handle, to, op] of [
    [(p: Opened) => p.handle('bot-d'), (p: Opened) => p.point('bot-b', 0.05), { kind: 'setParent', botId: id('bot-d'), parentId: id('hub'), index: 1 }],
    [(p: Opened) => p.handle(UNPLACED), (p: Opened) => p.point('bot-d'), { kind: 'place', botId: id(UNPLACED), target: { kind: 'parent', parentId: id('bot-d') } }],
    [(p: Opened) => p.handle(UNPLACED), (p: Opened) => p.head('g-2'), { kind: 'place', botId: id(UNPLACED), target: { kind: 'group', groupId: 'g-2' } }],
    [(p: Opened) => p.groupTools('보관').byClass('edit-handle')[0], (p: Opened) => p.head('g-1'), { kind: 'groupMove', groupId: 'g-2', index: 0 }],
  ] as const) {
    const p = open()
    const drag = dragFrom(handle(p))
    drag.to(to(p))
    drag.up(to(p))
    assert.deepEqual(p.ops, [op])
  }
})

for (const down of [26, 27]) {
  test(`a drop on the lower end of a group head (${down}) goes to the end of the group, of its first root too`, () => {
    const layout = manual()
    const dropOnHead = (p: Opened, name: string) => {
      const point = { clientX: 20, clientY: 100 + down }
      const drag = dragFrom(p.handle(name))
      drag.to(point)
      assert.equal(p.mark()?.getAttribute('data-kind'), 'box')
      assert.deepEqual(p.ops, [])
      drag.up(point)
      assert.deepEqual(p.ops, [{ kind: 'setGroup', botId: id(name), groupId: 'g-1' }])
      return boardViewOf(snapshot, p.state().layout).groups[0].roots.map((r) => r.botId)
    }
    assert.deepEqual(dropOnHead(open({ layout }), 'bot-d'), [id('hub'), id('bot-d')])
    const both = { ...layout, bots: { ...layout.bots, [id('bot-d')]: at(1, { group: 'g-1' }) } }
    assert.deepEqual(dropOnHead(open({ layout: both }), 'hub'), [id('bot-d'), id('hub')])
  })
}

test('a drop at the top of the first bot of a group, under the head, goes before that bot', () => {
  const p = open()
  const point = { clientX: 20, clientY: 128 }
  const drag = dragFrom(p.handle('bot-d'))
  drag.to(point)
  drag.up(point)
  assert.deepEqual(p.ops, [{ kind: 'setGroup', botId: id('bot-d'), groupId: 'g-1', index: 0 }])
})

test('when every bot is in a group there is a strip to drop on for no group, while editing only', () => {
  const layout = manual()
  layout.bots[id('bot-d')].group = 'g-1'
  assert.equal(open({ layout, editing: false }).strip(), null)
  assert.equal(open().strip(), null)
  const p = open({ layout })
  assert.match(p.strip()!.visibleText(), /그룹 없음/)
  const point = { clientX: 50, clientY: 100 + p.result().height + STRIP_HEIGHT / 2 }
  const drag = dragFrom(p.handle('bot-d'))
  drag.to(point)
  assert.notEqual(p.strip()!.getAttribute('data-drop'), null)
  drag.up(point)
  assert.deepEqual(p.ops, [{ kind: 'setGroup', botId: id('bot-d'), groupId: null }])
})

test('pointercancel, Escape, locking and a drop on nothing end a drag without an edit', () => {
  for (const end of [
    (p: Opened, drag: ReturnType<typeof dragFrom>) => drag.lose(),
    (p: Opened) => void p.board().fire('keydown', { key: 'Escape' }),
    (p: Opened) => p.toggle().click(),
    (p: Opened, drag: ReturnType<typeof dragFrom>) => drag.up({ clientX: 0, clientY: 0 }),
  ]) {
    const p = open()
    const drag = dragFrom(p.handle('bot-d'))
    drag.to(p.point('bot-a'))
    assert.ok(p.mark())
    end(p, drag)
    drag.up(p.point('bot-a'))
    assert.deepEqual([p.ops, p.mark(), refusedNames(p)], [[], null, []])
  }
})

test('a drop beside a bot, on an open card, or of a group on a dim bot asks for nothing', () => {
  const unfolded = manual()
  unfolded.groups[1].collapsed = false
  const px = (value: string | undefined) => Number((value ?? '0px').replace('px', ''))
  const boxOf = ({ style }: FakeElement) => ({ x: px(style.left), y: px(style.top), width: px(style.width), height: px(style.height) })
  function dropped(handle: (p: Opened) => FakeElement, at: (p: Opened) => { x: number; y: number }) {
    const p = open({ layout: unfolded, events: [{ type: 'bot.selected', botId: id('bot-d') }] })
    p.document.width = 350
    p.dispatch({ type: 'sheet.closed' })
    const { x, y } = at(p)
    const point = { clientX: 10 + x, clientY: 100 + y }
    const drag = dragFrom(handle(p))
    drag.to(point)
    const marked = p.mark() !== null
    const dim = refusedNames(p)
    drag.up(point)
    return { marked, dim, ops: p.ops }
  }
  const beside = dropped((p) => p.handle('bot-a'), (p) => {
    const { x, y, width, height } = boxOf(p.node('bot-d'))
    assert.equal(x + width, 322)
    return { x: 349, y: y + height / 2 }
  })
  assert.deepEqual(beside, { marked: false, dim: ['bot-a', 'bot-e'], ops: [] })
  const onCard = dropped((p) => p.handle('bot-a'), (p) => {
    const { x, y, width } = boxOf(p.shown('bot-card')[0])
    return { x: x + width / 2, y: y + p.document.cardHeight / 2 }
  })
  assert.deepEqual(onCard, { marked: false, dim: ['bot-a', 'bot-e'], ops: [] })
  const onDim = dropped((p) => p.groupTools('운영').byClass('edit-handle')[0], (p) => {
    const { x, y, width, height } = boxOf(p.node('bot-c'))
    return { x: x + width / 2, y: y + height / 2 }
  })
  assert.ok(onDim.dim.includes('bot-c'))
  assert.deepEqual([onDim.marked, onDim.ops], [false, []])
})

test('pressing a handle without moving selects the bot', () => {
  const p = open()
  const drag = dragFrom(p.handle('bot-a'))
  drag.up({ clientX: 1, clientY: 1 })
  assert.deepEqual([p.selected, p.ops], [[id('bot-a')], []])
})

test('a board read again during a drag is drawn, and the drop goes by what is drawn then', () => {
  const p = open()
  const drag = dragFrom(p.handle('bot-d'))
  drag.to(p.point('bot-a'))
  p.dispatch({ type: 'snapshot.received', snapshot: { ...snapshot, rev: 9 }, at: 0 })
  assert.ok(p.mark())
  const layout = manual()
  layout.bots[id('bot-a')].order = 1
  layout.bots[id('bot-b')].order = 0
  p.dispatch({ type: 'layout.received', layout })
  drag.up(p.point('bot-a'))
  assert.deepEqual(p.ops, [{ kind: 'setParent', botId: id('bot-d'), parentId: id('bot-a') }])
})

test('a drag ends when its bot goes away or is moved by another panel, and the next drag works', () => {
  const moved = manual()
  moved.bots[id('bot-d')] = at(0, { parent: id('hub') })
  for (const event of [
    { type: 'snapshot.received', snapshot: { ...snapshot, bots: snapshot.bots.filter((b) => b.id !== id('bot-d')) }, at: 0 },
    { type: 'layout.received', layout: moved },
  ] as PanelEvent[]) {
    const p = open()
    dragFrom(p.handle('bot-d')).to(p.point('bot-a'))
    p.dispatch(event)
    assert.deepEqual([p.mark(), refusedNames(p)], [null, []])
    const next = dragFrom(p.handle('bot-b'))
    next.to(p.point('hub', 0.05))
    next.up(p.point('hub', 0.05))
    assert.deepEqual(p.ops, [{ kind: 'setGroup', botId: id('bot-b'), groupId: 'g-1', index: 0 }])
  }
})

test("a bot's menu: its parent, its group, up, down, and to the root", () => {
  const p = open()
  p.menu('bot-b').click()
  assert.match(p.sheet()!.visibleText(), /bot-b/)
  assert.deepEqual(p.items(), ['상위 지정…', '그룹으로…', '위로', '아래로', '뿌리로'])
  p.item('위로').click()
  p.item('아래로').click()
  p.item('뿌리로').click()
  assert.deepEqual(p.ops, [
    { kind: 'setParent', botId: id('bot-b'), parentId: id('hub'), index: 0 },
    { kind: 'setParent', botId: id('bot-b'), parentId: id('hub'), index: 1 },
    { kind: 'setParent', botId: id('bot-b'), parentId: null },
  ])
  assert.equal(p.sheet(), null)
})

test('the parents to choose from leave out the bot, what is under it and the unplaced ones', () => {
  const p = open()
  p.menu('hub').click()
  p.item('상위 지정…').click()
  assert.deepEqual(p.items().sort(), ['bot-c', 'bot-d'])
  p.item('bot-c').click()
  assert.deepEqual(p.ops, [{ kind: 'setParent', botId: id('hub'), parentId: id('bot-c') }])
  assert.equal(p.sheet(), null)
})

test('a bot goes to any group, or to none', () => {
  const p = open()
  p.menu('bot-a').click()
  p.item('그룹으로…').click()
  assert.deepEqual(p.items(), ['운영', '보관', '그룹 없음'])
  p.item('그룹 없음').click()
  p.menu('bot-a').click()
  p.item('그룹으로…').click()
  p.item('보관').click()
  assert.deepEqual(p.ops, [
    { kind: 'setGroup', botId: id('bot-a'), groupId: null }, { kind: 'setGroup', botId: id('bot-a'), groupId: 'g-2' },
  ])
})

test('an unplaced bot is placed under a bot or in a group from its menu', () => {
  const p = open()
  p.menu(UNPLACED).click()
  assert.deepEqual(p.items(), ['배치…'])
  p.item('배치…').click()
  assert.deepEqual(p.items(), ['운영', '보관', '그룹 없음', 'hub 아래', 'bot-a 아래', 'bot-b 아래', 'bot-c 아래', 'bot-d 아래'])
  p.item('bot-c 아래').click()
  assert.deepEqual(p.ops, [{ kind: 'place', botId: id(UNPLACED), target: { kind: 'parent', parentId: id('bot-c') } }])
  for (const [name, groupId] of [['보관', 'g-2'], ['그룹 없음', null]] as const) {
    const q = open()
    q.menu(UNPLACED).click()
    q.item('배치…').click()
    q.item(name).click()
    assert.deepEqual(q.ops, [{ kind: 'place', botId: id(UNPLACED), target: { kind: 'group', groupId } }])
  }
})

test('what is not possible is said to be off, stays reachable, and does nothing', () => {
  const p = open()
  p.menu('bot-d').click()
  for (const name of ['위로', '아래로', '뿌리로']) {
    assert.equal(p.item(name).getAttribute('aria-disabled'), 'true', name)
    p.item(name).click()
  }
  assert.deepEqual(p.ops, [])
  p.menu('bot-b').click()
  assert.equal(p.item('위로').getAttribute('aria-disabled'), null)
})

test("a group's menu: rename, delete, fold, up and down", () => {
  const p = open()
  const menu = (name: string) => p.groupTools(name).byClass('edit-menu')[0].click()
  menu('운영')
  assert.deepEqual(p.items(), ['이름 변경', '삭제', '접기', '위로', '아래로'])
  p.item('아래로').click()
  p.item('위로').click()
  p.item('접기').click()
  menu('운영')
  p.item('펼치기').click()
  menu('보관')
  p.item('삭제').click()
  assert.deepEqual(p.ops, [
    { kind: 'groupMove', groupId: 'g-1', index: 1 }, { kind: 'groupMove', groupId: 'g-1', index: 0 },
    { kind: 'groupCollapse', groupId: 'g-1', collapsed: true }, { kind: 'groupCollapse', groupId: 'g-1', collapsed: false },
    { kind: 'groupDelete', groupId: 'g-2' },
  ])
  assert.deepEqual(p.headings(), ['운영 (3)', '그룹 없음 (2)', '미배치 (1)'], 'bot-c stays, in no group')
})

test('a group is made and renamed in the panel, by button or Enter, with a name of 1 to 40 characters', () => {
  const p = open()
  p.root.onlyButton('그룹 +').click()
  assert.equal(p.document.activeElement, p.input())
  for (const bad of ['', '   ', 'x'.repeat(41)]) {
    p.input().value = bad
    p.item('만들기').click()
    assert.match(p.sheet()!.visibleText(), /1~40자/, JSON.stringify(bad))
  }
  assert.deepEqual(p.ops, [])
  p.input().value = '새 그룹'
  p.input().fire('keydown', { key: 'Enter', isComposing: true })
  assert.deepEqual(p.ops, [], 'the Enter that ends composing a letter is not the answer')
  p.input().fire('keydown', { key: 'Enter' })
  assert.deepEqual(p.ops, [{ kind: 'groupCreate', name: '새 그룹' }])
  assert.equal(p.sheet(), null)
  p.groupTools('새 그룹').byClass('edit-menu')[0].click()
  p.item('이름 변경').click()
  assert.equal(p.input().value, '새 그룹')
  p.input().value = '실험'
  p.item('저장').click()
  assert.deepEqual(p.ops.at(-1), { kind: 'groupRename', groupId: 'g-3', name: '실험' })
  p.root.onlyButton('그룹 +').click()
  assert.equal(p.input().value, '')
  assert.doesNotMatch(p.sheet()!.visibleText(), /1~40자/)
})

test('a name being written stays while the board is read again', () => {
  const p = open()
  p.root.onlyButton('그룹 +').click()
  p.input().value = '쓰는 중'
  p.dispatch({ type: 'snapshot.received', snapshot: { ...snapshot, rev: 9 }, at: 0 })
  assert.equal(p.input().value, '쓰는 중')
})

test('a group can be made on an automatic board, and is drawn while it is empty', () => {
  const p = open({ layout: createEmptyLayout() })
  p.root.onlyButton('그룹 +').click()
  p.input().value = '운영'
  p.item('만들기').click()
  assert.ok(p.headings().includes('운영 (0)'))
})

test('the first edit of an automatic board leaves every bot where it was drawn: hierarchies, pairs, and bots with no relation', () => {
  const shuffles: ((bots: Snapshot['bots']) => Snapshot['bots'])[] = [(bots) => bots, (bots) => bots.toReversed()]
  for (const structure of STRUCTURES) {
    for (const shuffle of shuffles) {
      const { snapshot: read } = demoBoard(structure)
      const bots = shuffle(read.bots)
      const shuffled = { ...read, bots }
      const drawn = (layout: Layout) => layoutNarrow(boardViewOf(shuffled, layout), bots, { width: 300 }).nodes.map((n) => n.botId)
      const res = applyEdit(createEmptyLayout(), { kind: 'groupCreate', name: 'x' }, editContextOf(shuffled, 0))
      assert.ok(res.ok)
      assert.deepEqual(drawn(res.layout), drawn(createEmptyLayout()), structure)
    }
  }
})

test('a reset is asked for in the panel, and can be left', () => {
  const p = open()
  p.root.onlyButton('자동 추론으로 초기화').click()
  p.item('취소').click()
  assert.deepEqual([p.ops, p.sheet()], [[], null])
  p.root.onlyButton('자동 추론으로 초기화').click()
  p.item('초기화').click()
  assert.deepEqual([p.ops, p.sheet(), p.state().layout?.mode], [[{ kind: 'reset' }], null, 'auto'])
})

test('undo is offered while there is something to undo, and restore right after a reset', () => {
  const p = open()
  assert.deepEqual(p.tools(), ['그룹 +', '자동 추론으로 초기화'])
  p.dispatch({ type: 'undo.changed', undoable: 'edit' })
  assert.deepEqual(p.tools(), ['그룹 +', '자동 추론으로 초기화', '실행 취소'])
  p.root.onlyButton('실행 취소').click()
  p.dispatch({ type: 'undo.changed', undoable: 'reset' })
  assert.deepEqual(p.tools(), ['그룹 +', '자동 추론으로 초기화', '실행 취소', '되돌리기'])
  const restore = p.root.onlyButton('되돌리기')
  restore.focus()
  restore.click()
  assert.equal(p.undos(), 2)
  p.dispatch({ type: 'undo.changed', undoable: null })
  assert.equal(p.document.activeElement, p.toggle(), 'focus is not left on a button that went away')
})

test('Alt with up or down moves a bot among its siblings, and a group among the groups', () => {
  const p = open()
  const main = p.node('bot-b').byClass('bot-main')[0]
  main.focus()
  assert.equal(main.fire('keydown', { key: 'ArrowUp', altKey: true }).defaultPrevented, true)
  assert.equal(p.document.activeElement, main, 'focus goes with the bot')
  main.fire('keydown', { key: 'ArrowUp', altKey: true })
  main.fire('keydown', { key: 'ArrowDown', altKey: true })
  main.fire('keydown', { key: 'ArrowDown' })
  const group = p.groupTools('보관').byClass('edit-menu')[0]
  group.fire('keydown', { key: 'ArrowUp', altKey: true })
  assert.deepEqual(p.ops, [
    { kind: 'setParent', botId: id('bot-b'), parentId: id('hub'), index: 0 },
    { kind: 'setParent', botId: id('bot-b'), parentId: id('hub'), index: 1 },
    { kind: 'groupMove', groupId: 'g-2', index: 0 },
  ])
})

test('Ctrl+Z and Cmd+Z undo, on a Korean keyboard too, but not in a name being written', () => {
  const p = open()
  p.node('hub').fire('keydown', { key: 'z', ctrlKey: true })
  p.board().fire('keydown', { key: 'ㅋ', code: 'KeyZ', metaKey: true })
  assert.equal(p.undos(), 2)
  p.board().fire('keydown', { key: 'z', ctrlKey: true, shiftKey: true })
  p.board().fire('keydown', { key: 'z' })
  p.root.onlyButton('그룹 +').click()
  p.input().fire('keydown', { key: 'z', ctrlKey: true })
  assert.equal(p.undos(), 2)
})

test('Escape closes the menu or form, and focus goes back to what opened it', () => {
  const p = open()
  const menu = p.menu('bot-a')
  menu.focus()
  menu.click()
  assert.equal(p.document.activeElement, p.item('상위 지정…'))
  p.item('상위 지정…').click()
  assert.equal(p.document.activeElement, p.sheet()!.byClass('sheet-item')[0])
  p.sheet()!.fire('keydown', { key: 'Escape' })
  assert.deepEqual([p.sheet(), p.document.activeElement === menu, p.ops], [null, true, []])
})

test('after an edit from a menu focus goes back to the menu, or to the toggle when the menu went away', () => {
  const p = open()
  p.menu('bot-a').focus()
  p.menu('bot-a').click()
  p.item('뿌리로').focus()
  p.item('뿌리로').click()
  assert.equal(p.document.activeElement, p.menu('bot-a'))
  const menu = p.groupTools('보관').byClass('edit-menu')[0]
  menu.focus()
  menu.click()
  p.item('삭제').focus()
  p.item('삭제').click()
  assert.equal(p.document.activeElement, p.toggle())
})

test('every menu button has a name, and says if its menu is open', () => {
  const p = open()
  assert.equal(p.menu('hub').accessibleName(), 'hub 편집 메뉴')
  assert.equal(p.groupTools('운영').byClass('edit-menu')[0].accessibleName(), '운영 그룹 메뉴')
  assert.equal(p.menu('hub').getAttribute('aria-expanded'), 'false')
  p.menu('hub').click()
  assert.equal(p.menu('hub').getAttribute('aria-expanded'), 'true')
  assert.equal(p.menu('hub').getAttribute('aria-controls'), p.sheet()!.id)
  p.menu('hub').click()
  assert.equal(p.sheet(), null, 'pressing it again closes it')
})

test('what people named, bots and groups, is never in an attribute', () => {
  const p = open()
  p.dispatch({ type: 'snapshot.received', snapshot: { ...snapshot, bots: snapshot.bots.map((b) => ({ ...b, name: `이름 ${b.name}` })) }, at: 0 })
  for (const press of [() => p.menu('bot-b').click(), () => p.item('상위 지정…').click(), () => p.groupTools('운영').byClass('edit-menu')[0].click()]) {
    press()
    assert.match(p.sheet()!.visibleText(), /이름|운영/)
    const values = p.root.all(() => true).flatMap((n) => n.attributeValues())
    for (const name of ['이름 ', '운영']) assert.ok(!values.some((v) => v.includes(name)), name)
  }
})

test('every text of editing is in the language chosen', () => {
  setLanguage('en')
  const p = open({ layout: { ...manual(), groups: [{ id: 'g-1', name: 'one', collapsed: false }, { id: 'g-2', name: 'two', collapsed: false }] } })
  p.dispatch({ type: 'undo.changed', undoable: 'reset' })
  const korean = /[가-힣]/
  for (const sheet of [
    { kind: 'bot', botId: id('hub') }, { kind: 'bot', botId: id(UNPLACED) }, { kind: 'botParent', botId: id('hub') }, { kind: 'botGroup', botId: id('hub') },
    { kind: 'botPlace', botId: id(UNPLACED) }, { kind: 'group', groupId: 'g-1' }, { kind: 'groupRename', groupId: 'g-1' }, { kind: 'groupCreate' }, { kind: 'reset' },
  ] as const) {
    p.dispatch({ type: 'sheet.opened', sheet })
    assert.doesNotMatch(p.board().visibleText(), korean, sheet.kind)
    assert.ok(p.sheet()!.visibleText() !== '')
  }
})

for (const padding of [0, 12]) {
  test(`a panel with ${padding}px beside the graph made wider or narrower stays in editing, with the same bot open, the same menu, and what is written in it`, () => {
    const p = open({ width: 419, padding })
    const layoutShown = () => p.root.byClass('graph')[0].getAttribute('data-layout')
    const resize = (width: number) => {
      p.document.width = width
      p.dispatch({ type: 'snapshot.received', snapshot: { ...snapshot, rev: width }, at: 0 })
    }
    p.node('bot-a').byClass('bot-main')[0].click()
    p.menu('bot-b').focus()
    p.menu('bot-b').click()
    const shown = () => ({
      selected: p.state().selectedBotId, editing: p.state().editing, toggle: p.toggle().accessibleName(), sheet: p.state().sheet,
      items: p.items(), handles: p.shown('edit-handle').length, card: p.shown('bot-card').length, focus: p.document.activeElement?.accessibleName(),
    })
    const before = shown()
    assert.deepEqual([before.selected, before.editing, before.sheet, before.card, layoutShown()], [id('bot-a'), true, { kind: 'bot', botId: id('bot-b') }, 1, 'narrow'])
    for (const [width, layout] of [[420, 'wide'], [419, 'narrow'], [420, 'wide'], [800, 'wide'], [419, 'narrow'], [480, 'wide'], [300, 'narrow']] as const) {
      resize(width)
      assert.deepEqual([layoutShown(), p.root.byClass('graph')[0].clientWidth], [layout, width - 2 * padding])
      assert.deepEqual(shown(), before, `${width}px`)
    }
    p.root.onlyButton('그룹 +').click()
    p.input().value = '쓰는 중'
    resize(800)
    assert.deepEqual([p.input().value, p.document.activeElement === p.input(), layoutShown()], ['쓰는 중', true, 'wide'])
    assert.deepEqual(p.ops, [])
  })
}

test('focus stays on a bot that the change of layout moves', () => {
  const p = open({ width: 300 })
  const menu = p.menu('bot-b')
  menu.focus()
  for (const width of [800, 300]) {
    p.document.width = width
    p.dispatch({ type: 'sheet.closed' })
    assert.equal(p.document.activeElement, menu)
  }
})

test('a drag through a change of layout ends without an edit, or drops by what is drawn then, and the next one works', () => {
  for (const [from, to] of [[300, 800], [800, 300], [480, 800]]) {
    const p = open({ width: from })
    const drag = dragFrom(p.handle('bot-d'))
    drag.to(p.point('bot-a'))
    p.document.width = to
    p.dispatch({ type: 'sheet.closed' })
    assert.deepEqual([p.ops, p.state().editing], [[], true])
    drag.up(p.point('bot-a'))
    assert.ok(p.ops.length <= 1)
    for (const op of p.ops) assert.deepEqual(op, { kind: 'setParent', botId: id('bot-d'), parentId: id('bot-a') })
    assert.deepEqual([p.mark(), refusedNames(p)], [null, []])
    const done = p.ops.length
    const next = dragFrom(p.handle('bot-b'))
    next.to(p.point('bot-a'))
    next.up(p.point('bot-a'))
    assert.deepEqual(p.ops.slice(done), [{ kind: 'setParent', botId: id('bot-b'), parentId: id('bot-a') }])
  }
})

for (const width of [480, 800]) {
  test(`wide at ${width}px: dragging asks for nothing until it is dropped, and then for one edit; where it cannot go is dim`, () => {
    const p = open({ width })
    const drag = dragFrom(p.handle('hub'))
    for (const name of ['bot-a', 'bot-d', 'bot-e', 'bot-d']) for (const along of [0.1, 0.5, 0.9]) drag.to(p.beside(name, along))
    assert.deepEqual([p.ops, refusedNames(p)], [[], ['bot-a', 'bot-b', 'bot-e', 'hub']])
    drag.to(p.beside('bot-d', 0.5))
    assert.deepEqual([p.mark()!.getAttribute('data-kind'), p.mark()!.style.left], ['box', p.node('bot-d').style.left])
    drag.to(p.beside('bot-d', 0.9))
    assert.deepEqual([p.mark()!.getAttribute('data-kind'), p.mark()!.style.width, p.mark()!.style.height], ['line', '2px', p.node('bot-d').style.height])
    drag.to(p.beside('bot-a', 0.5))
    assert.equal(p.mark(), null, 'under itself')
    drag.up(p.beside('bot-d', 0.5))
    assert.deepEqual(p.ops, [{ kind: 'setParent', botId: id('hub'), parentId: id('bot-d') }])
    assert.deepEqual([p.mark(), refusedNames(p), p.node('hub').getAttribute('data-dragging')], [null, [], null])
  })

  test(`wide at ${width}px: each place to drop asks for its one edit, and the bots stand there then`, () => {
    for (const [handle, to, op] of [
      [(p: Opened) => p.handle('bot-d'), (p: Opened) => p.beside('bot-b', 0.1), { kind: 'setParent', botId: id('bot-d'), parentId: id('hub'), index: 1 }],
      [(p: Opened) => p.handle('bot-b'), (p: Opened) => p.beside('bot-a', 0.1), { kind: 'setParent', botId: id('bot-b'), parentId: id('hub'), index: 0 }],
      [(p: Opened) => p.handle('bot-d'), (p: Opened) => p.head('g-2'), { kind: 'setGroup', botId: id('bot-d'), groupId: 'g-2' }],
      [(p: Opened) => p.handle('bot-a'), (p: Opened) => p.head('ungrouped'), { kind: 'setGroup', botId: id('bot-a'), groupId: null }],
      [(p: Opened) => p.handle(UNPLACED), (p: Opened) => p.beside('bot-d', 0.5), { kind: 'place', botId: id(UNPLACED), target: { kind: 'parent', parentId: id('bot-d') } }],
      [(p: Opened) => p.handle(UNPLACED), (p: Opened) => p.beside('bot-d', 0.9), { kind: 'place', botId: id(UNPLACED), target: { kind: 'group', groupId: null }, index: 1 }],
      [(p: Opened) => p.groupTools('보관').byClass('edit-handle')[0], (p: Opened) => p.head('g-1'), { kind: 'groupMove', groupId: 'g-2', index: 0 }],
    ] as const) {
      const p = open({ width })
      const drag = dragFrom(handle(p))
      drag.to(to(p))
      assert.deepEqual(p.ops, [])
      drag.up(to(p))
      assert.deepEqual(p.ops, [op])
    }
    const p = open({ width })
    const left = (name: string) => Number(p.node(name).style.left.replace('px', ''))
    assert.ok(left('bot-a') < left('bot-b'))
    const drag = dragFrom(p.handle('bot-b'))
    drag.to(p.beside('bot-a', 0.1))
    drag.up(p.beside('bot-a', 0.1))
    assert.ok(left('bot-b') < left('bot-a'))
  })
}

test('wide: Alt with up or down, and the menu, move a bot among its siblings, though it stands in a layer of others too', () => {
  const layout = manual()
  layout.bots[id('bot-d')] = at(0, { parent: id('bot-a') })
  layout.bots[id(UNPLACED)] = at(1, { parent: id('bot-a') })
  layout.bots[id('bot-c')] = at(0, { parent: id('bot-b') })
  for (const width of [300, 480, 800]) {
    const p = open({ layout, width })
    const main = p.node(UNPLACED).byClass('bot-main')[0]
    main.focus()
    main.fire('keydown', { key: 'ArrowDown', altKey: true })
    main.fire('keydown', { key: 'ArrowUp', altKey: true })
    p.menu('bot-a').click()
    p.item('아래로').click()
    assert.deepEqual(p.ops, [
      { kind: 'setParent', botId: id(UNPLACED), parentId: id('bot-a'), index: 0 },
      { kind: 'setParent', botId: id('bot-a'), parentId: id('hub'), index: 1 },
    ])
  }
})

test('the first edit of an automatic board in the wide layout leaves the order stored that the narrow one draws', () => {
  for (const structure of STRUCTURES) {
    const { snapshot: read } = demoBoard(structure)
    const res = applyEdit(createEmptyLayout(), { kind: 'groupCreate', name: 'x' }, editContextOf(read, 0))
    assert.ok(res.ok)
    for (const width of [480, 800]) {
      const wide = layoutBoard(boardViewOf(read, res.layout), read.bots, { width })
      const view = boardViewOf(read, res.layout)
      const siblings = new Map<string | null, string[]>()
      const parentOf = new Map(wide.primaryEdges.map((e) => [e.to, e.from]))
      for (const { botId } of wide.nodes) {
        const parent = parentOf.get(botId) ?? null
        siblings.set(parent, [...(siblings.get(parent) ?? []), botId])
      }
      assert.deepEqual(siblings.get(null), view.ungrouped.map((n) => n.botId))
      for (const root of view.ungrouped) assert.deepEqual(siblings.get(root.botId) ?? [], root.children.map((n) => n.botId))
    }
  }
})
