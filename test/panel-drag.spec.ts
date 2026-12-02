// Dragging on the board: pointer events, and what a drop means where (docs/design.md 7.2; ADR 0001 F8).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveBoard, type Layout, type LayoutBot, type LayoutOp } from '../src/board/layout.ts'
import { STRIP_HEIGHT, createPointerDrag, dropAt, botsRefusingDrop, type DragSource, type DropScene, type Point } from '../src/panel/drag.ts'
import { layoutNarrow } from '../src/shared/auto-layout.ts'
import { listFiles, readRepoFile } from './guards.ts'
import { FakeDocument, asElement, demoBoard } from './panel-fakes.ts'

const hub = demoBoard('hub')
const { id } = hub
const nameOf = (botId: string) => hub.snapshot.bots.find((b) => b.id === botId)!.name

const at = (order: number, change: Partial<LayoutBot> = {}): LayoutBot => ({ parent: null, group: null, order, lastSeenAt: 0, ...change })

function manual(change: Record<string, LayoutBot> = {}): Layout {
  return {
    schema: 1, rev: 4, updatedAt: 0, mode: 'manual', locked: true,
    groups: [{ id: 'g-1', name: 'one', collapsed: false }, { id: 'g-2', name: 'two', collapsed: true }],
    bots: {
      [id('hub')]: at(0, { group: 'g-1' }), [id('bot-a')]: at(0, { parent: id('hub') }), [id('bot-b')]: at(1, { parent: id('hub') }),
      [id('bot-c')]: at(0, { group: 'g-2' }), [id('bot-d')]: at(0), ...change,
    },
  }
}

function scene(layout: Layout, width = 300, card: { botId: string; height: number } | null = null): DropScene {
  const { bots, graph, builtAt } = hub.snapshot
  const ids = bots.map((b) => b.id)
  const parent: Record<string, string | null> = Object.fromEntries(ids.map((botId) => [botId, null]))
  for (const e of graph.edges) if (e.primary) parent[e.to] = e.from
  const view = resolveBoard({ bots: ids, parent, edges: graph.edges }, layout, builtAt)
  return { result: layoutNarrow(view, bots, { width, card }), view, layout }
}

const bot = (name: string): DragSource => ({ kind: 'bot', botId: id(name) })

function nodeIn({ result }: DropScene, name: string) {
  return result.nodes.find((n) => n.botId === id(name))!
}
function inNode(s: DropScene, name: string, down: number): Point {
  const n = nodeIn(s, name)
  return { x: n.x + n.width / 2, y: n.y + n.height * down }
}
function onHead(s: DropScene, sectionId: string): Point {
  return { x: 40, y: s.result.sections.find((g) => g.id === sectionId)!.y + 10 }
}

const opAt = (s: DropScene, source: DragSource, point: Point): LayoutOp | null => dropAt(source, point, s)?.op ?? null

const under = (name: string, parent: string, index?: number): LayoutOp =>
  ({ kind: 'setParent', botId: id(name), parentId: id(parent), ...(index === undefined ? {} : { index }) })
const root = (name: string, groupId: string | null, index?: number): LayoutOp =>
  ({ kind: 'setGroup', botId: id(name), groupId, ...(index === undefined ? {} : { index }) })

test('on another bot: under it, at the end', () => {
  const s = scene(manual())
  assert.deepEqual(opAt(s, bot('bot-d'), inNode(s, 'bot-a', 0.5)), under('bot-d', 'bot-a'))
  assert.deepEqual(opAt(s, bot('bot-a'), inNode(s, 'bot-d', 0.5)), under('bot-a', 'bot-d'))
  assert.deepEqual(opAt(s, bot('hub'), inNode(s, 'bot-d', 0.5)), under('hub', 'bot-d'), 'with what is under it')
})

test('in the gap between siblings: to that place, also under another parent', () => {
  const s = scene(manual())
  assert.deepEqual(opAt(s, bot('bot-b'), inNode(s, 'bot-a', 0.05)), under('bot-b', 'hub', 0))
  assert.deepEqual(opAt(s, bot('bot-d'), inNode(s, 'bot-b', 0.05)), under('bot-d', 'hub', 1))
  assert.deepEqual(opAt(s, bot('bot-d'), inNode(s, 'bot-a', 0.95)), under('bot-d', 'hub', 1))
  assert.deepEqual(opAt(s, bot('bot-d'), inNode(s, 'bot-b', 0.95)), under('bot-d', 'hub', 2))
  assert.deepEqual(opAt(s, bot('bot-a'), inNode(s, 'bot-b', 0.95)), under('bot-a', 'hub', 1), 'counted without itself')
  assert.deepEqual(opAt(s, bot('bot-d'), inNode(s, 'hub', 0.95)), under('bot-d', 'hub', 0), 'under a bot with bots under it: before the first')
  const gap = { x: 60, y: nodeIn(s, 'bot-b').y - 2 }
  assert.deepEqual(opAt(s, bot('bot-d'), gap), under('bot-d', 'hub', 1), 'between the boxes')
})

test('in the gap between roots: to that place in their group', () => {
  const s = scene(manual())
  assert.deepEqual(opAt(s, bot('bot-a'), inNode(s, 'hub', 0.05)), root('bot-a', 'g-1', 0))
  assert.deepEqual(opAt(s, bot('bot-a'), inNode(s, 'bot-d', 0.05)), root('bot-a', null, 0))
  assert.deepEqual(opAt(s, bot('bot-a'), inNode(s, 'bot-d', 0.95)), root('bot-a', null, 1))
})

test('a place is counted with the bots that are not in the bot list now', () => {
  const s = scene(manual({
    '00000000-0000-4000-8000-0000000000aa': at(0, { parent: id('hub') }), [id('bot-a')]: at(1, { parent: id('hub') }), [id('bot-b')]: at(2, { parent: id('hub') }),
  }))
  assert.deepEqual(opAt(s, bot('bot-d'), inNode(s, 'bot-a', 0.05)), under('bot-d', 'hub', 1))
})

test('on a group head, folded or not: a root of that group, at the end', () => {
  const s = scene(manual())
  assert.deepEqual(opAt(s, bot('bot-a'), onHead(s, 'g-1')), root('bot-a', 'g-1'))
  assert.deepEqual(opAt(s, bot('hub'), onHead(s, 'g-2')), root('hub', 'g-2'))
})

test('a head ends where its first bot starts: not a pixel of it is the gap before that bot', () => {
  const s = scene(manual({ [id('bot-d')]: at(1, { group: 'g-1' }) }), 350)
  const [{ y, headerHeight, nodes: [first] }] = s.result.sections
  assert.deepEqual([y, headerHeight, first.y], [0, 28, 28])
  for (let down = 0; down < 28; down += 0.5) {
    for (const x of [0, first.x, first.x + first.width / 2, first.x + first.width, 350]) {
      assert.deepEqual(opAt(s, bot('bot-a'), { x, y: down }), root('bot-a', 'g-1'), `${x}, ${down}`)
      assert.deepEqual(opAt(s, bot('hub'), { x, y: down }), root('hub', 'g-1'), `its own first root, ${x}, ${down}`)
    }
  }
  assert.deepEqual(opAt(s, bot('bot-a'), { x: 20, y: 28 }), root('bot-a', 'g-1', 0))
  assert.equal(opAt(s, bot('hub'), { x: 20, y: 28 }), null, 'itself')
  for (const down of [26, 27]) {
    assert.deepEqual(dropAt(bot('bot-a'), { x: 20, y: down }, s)?.mark, { kind: 'box', x: 0, y: 0, width: 350, height: 28 })
  }
})

test('the head of "no group" is not the gap before its first bot either; where there is no head, that gap stays', () => {
  const s = scene(manual())
  const ungrouped = s.result.sections.find((g) => g.kind === 'ungrouped')!
  const lowest = { x: 20, y: ungrouped.y + ungrouped.headerHeight - 1 }
  assert.deepEqual(opAt(s, bot('bot-a'), lowest), root('bot-a', null))
  assert.deepEqual(opAt(s, bot('bot-a'), { x: 20, y: lowest.y + 1 }), root('bot-a', null, 0))
  const auto = scene({ schema: 1, rev: 0, updatedAt: 0, mode: 'auto', locked: true, groups: [], bots: {} })
  const [{ headerHeight, nodes: [first] }] = auto.result.sections
  assert.equal(headerHeight, 0)
  const other = auto.result.nodes.findLast((n) => n.depth === 1)!
  assert.deepEqual(dropAt({ kind: 'bot', botId: other.botId }, { x: first.x + 20, y: first.y - 1 }, auto)?.op, {
    kind: 'setGroup', botId: other.botId, groupId: null, index: 0,
  })
})

test('on "no group": a root of no group; when no bot is there, in the strip under the board', () => {
  const s = scene(manual())
  assert.deepEqual(opAt(s, bot('bot-a'), onHead(s, 'ungrouped')), root('bot-a', null))
  const all = scene(manual({ [id('bot-d')]: at(1, { group: 'g-1' }) }))
  assert.ok(!all.result.sections.some((g) => g.kind === 'ungrouped'))
  const strip = { x: 40, y: all.result.height + STRIP_HEIGHT / 2 }
  assert.deepEqual(dropAt(bot('bot-a'), strip, all), { op: root('bot-a', null), mark: { kind: 'strip' } })
  assert.equal(opAt(all, bot('bot-a'), { x: 40, y: all.result.height + STRIP_HEIGHT + 20 }), null)
  assert.equal(opAt(s, bot('bot-a'), { x: 40, y: s.result.height + STRIP_HEIGHT / 2 }), null, 'there is no strip while the section is there')
})

test('an unplaced bot is placed wherever a placed one could go', () => {
  const s = scene(manual())
  const place = (target: object, index?: number) => ({ kind: 'place', botId: id('bot-e'), target, ...(index === undefined ? {} : { index }) })
  assert.deepEqual(opAt(s, bot('bot-e'), inNode(s, 'bot-a', 0.5)), place({ kind: 'parent', parentId: id('bot-a') }))
  assert.deepEqual(opAt(s, bot('bot-e'), inNode(s, 'bot-b', 0.05)), place({ kind: 'parent', parentId: id('hub') }, 1))
  assert.deepEqual(opAt(s, bot('bot-e'), inNode(s, 'bot-d', 0.95)), place({ kind: 'group', groupId: null }, 1))
  assert.deepEqual(opAt(s, bot('bot-e'), onHead(s, 'g-2')), place({ kind: 'group', groupId: 'g-2' }))
  assert.deepEqual(opAt(s, bot('bot-e'), onHead(s, 'ungrouped')), place({ kind: 'group', groupId: null }))
})

test('nothing goes to itself, under itself, onto an unplaced bot, outside, or where it is already', () => {
  const s = scene(manual())
  for (const name of ['hub', 'bot-a', 'bot-b']) {
    for (const down of [0.3, 0.5, 0.7]) assert.equal(opAt(s, bot('hub'), inNode(s, name, down)), null, name)
  }
  assert.equal(opAt(s, bot('hub'), inNode(s, 'bot-a', 0.05)), null, 'a gap under itself')
  assert.equal(opAt(s, bot('hub'), inNode(s, 'hub', 0.95)), null)
  assert.equal(opAt(s, bot('bot-a'), inNode(s, 'bot-e', 0.5)), null)
  assert.equal(opAt(s, bot('bot-e'), onHead(s, 'unplaced')), null)
  for (const point of [{ x: -1, y: 20 }, { x: 301, y: 20 }, { x: 40, y: -1 }]) assert.equal(opAt(s, bot('bot-d'), point), null)
  assert.equal(opAt(s, bot('bot-a'), inNode(s, 'bot-a', 0.05)), null)
  assert.equal(opAt(s, bot('bot-a'), inNode(s, 'bot-b', 0.05)), null)
  assert.equal(opAt(s, bot('bot-b'), inNode(s, 'bot-a', 0.95)), null)
  assert.equal(opAt(s, { kind: 'bot', botId: '00000000-0000-4000-8000-0000000000ff' }, inNode(s, 'bot-a', 0.5)), null, 'a bot that went away')
})

test('beside a bot, left or right, is no place to drop: lines are there', () => {
  const s = scene(manual(), 350)
  for (const name of ['hub', 'bot-a', 'bot-b', 'bot-d']) {
    const n = nodeIn(s, name)
    for (const down of [0.05, 0.5, 0.95]) {
      const y = n.y + n.height * down
      const other = bot(name === 'bot-d' ? 'bot-a' : 'bot-d')
      for (const x of [n.x - 1, n.x + n.width + 1, 349]) assert.equal(opAt(s, other, { x, y }), null, `${name} at ${x}`)
      for (const x of [n.x, n.x + n.width]) assert.notEqual(opAt(s, other, { x, y }), null, `${name} at ${x}`)
    }
  }
})

test('the open card of a bot is no place to drop', () => {
  for (const name of ['hub', 'bot-a', 'bot-d']) {
    const s = scene(manual(), 350, { botId: id(name), height: 120 })
    const card = s.result.card!
    const other = bot(name === 'bot-d' ? 'bot-b' : 'bot-d')
    for (const x of [card.x + 1, card.x + card.width / 2, card.x + card.width - 1]) {
      for (const y of [card.y, card.y + 60, card.y + card.height]) assert.equal(opAt(s, other, { x, y }), null, name)
    }
  }
})

test('every bot of a row is a place of its own, three or more of them too, and not what is between them', () => {
  const s = scene(manual())
  const { result } = s
  const left: Record<string, number> = { 'bot-a': 14, 'bot-b': 114, hub: 214 }
  const nodes = result.nodes.map((n) => (nameOf(n.botId) in left ? { ...n, x: left[nameOf(n.botId)], y: 28, width: 80, height: 62 } : n))
  const row: DropScene = {
    ...s,
    result: { ...result, nodes, sections: result.sections.map((g) => ({ ...g, nodes: nodes.filter((n) => n.sectionId === g.id) })) },
  }
  for (const [name, x] of Object.entries(left)) {
    assert.deepEqual(opAt(row, bot('bot-d'), { x: x + 40, y: 59 }), under('bot-d', name))
    assert.equal(opAt(row, bot('bot-d'), { x: x + 82, y: 59 }), null)
  }
})

test('a group goes before or after another by its head, not by a bot, a card or a margin of it', () => {
  const layout: Layout = { ...manual(), groups: ['g-1', 'g-2'].map((gid) => ({ id: gid, name: gid, collapsed: false })) }
  const s = scene(layout, 350, { botId: id('hub'), height: 120 })
  const group = (groupId: string): DragSource => ({ kind: 'group', groupId })
  const [one, two] = s.result.sections
  for (const [source, name] of [['g-1', 'bot-c'], ['g-2', 'hub'], ['g-2', 'bot-a'], ['g-2', 'bot-b']] as const) {
    for (const down of [0, 0.3, 0.5, 0.7, 0.99]) assert.equal(opAt(s, group(source), inNode(s, name, down)), null, `${source} on ${name}`)
    const n = nodeIn(s, name)
    assert.equal(opAt(s, group(source), { x: n.x + n.width + 5, y: n.y + n.height / 2 }), null, `${source} beside ${name}`)
  }
  const card = s.result.card!
  assert.equal(opAt(s, group('g-2'), { x: card.x + card.width / 2, y: card.y + card.height / 2 }), null)
  assert.deepEqual(opAt(s, group('g-2'), { x: 40, y: one.y + 5 }), { kind: 'groupMove', groupId: 'g-2', index: 0 })
  assert.deepEqual(opAt(s, group('g-1'), { x: 40, y: two.y + 20 }), { kind: 'groupMove', groupId: 'g-1', index: 1 })
  assert.deepEqual(opAt(s, group('g-1'), { x: 40, y: two.y + two.height - 1 }), { kind: 'groupMove', groupId: 'g-1', index: 1 }, 'the gap after it')
  assert.equal(opAt(s, group('g-1'), { x: 40, y: two.y + 5 }), null, 'where it is already')
})

test('a dim bot never takes a drop, of a bot or of a group', () => {
  const layout: Layout = { ...manual(), groups: ['g-1', 'g-2'].map((gid) => ({ id: gid, name: gid, collapsed: false })) }
  const s = scene(layout, 350, { botId: id('bot-a'), height: 120 })
  const sources: DragSource[] = [...hub.snapshot.bots.map((b) => bot(b.name)), { kind: 'group', groupId: 'g-1' }, { kind: 'group', groupId: 'g-2' }]
  for (const source of sources) {
    const dim = s.result.nodes.filter((n) => botsRefusingDrop(source, s.view).has(n.botId))
    assert.ok(dim.length > 0)
    for (const n of dim) {
      for (let x = n.x; x <= n.x + n.width; x += 7) {
        for (let y = n.y; y < n.y + n.height; y += 3) assert.equal(opAt(s, source, { x, y }), null, `${JSON.stringify(source)} on ${nameOf(n.botId)}`)
      }
    }
  }
})

test('a bot cannot be dropped on itself, on what is under it, or on an unplaced bot; a group on no bot', () => {
  const { view } = scene(manual())
  const refused = (source: DragSource) => hub.snapshot.bots.filter((b) => botsRefusingDrop(source, view).has(b.id)).map((b) => b.name).sort()
  assert.deepEqual(refused(bot('hub')), ['bot-a', 'bot-b', 'bot-e', 'hub'])
  assert.deepEqual(refused(bot('bot-a')), ['bot-a', 'bot-e'])
  assert.deepEqual(refused({ kind: 'group', groupId: 'g-1' }), hub.snapshot.bots.map((b) => nameOf(b.id)).sort())
})

test('an automatic board takes a bot under another, and between siblings', () => {
  const s = scene({ schema: 1, rev: 0, updatedAt: 0, mode: 'auto', locked: true, groups: [], bots: {} })
  assert.deepEqual(opAt(s, bot('bot-a'), inNode(s, 'bot-c', 0.5)), under('bot-a', 'bot-c'))
  const [first] = s.result.nodes.filter((n) => n.depth === 1)
  const other = s.result.nodes.findLast((n) => n.depth === 1)!
  const op = dropAt({ kind: 'bot', botId: other.botId }, { x: first.x + 20, y: first.y + 2 }, s)?.op
  assert.ok(op?.kind === 'setParent' && op.parentId === id('hub') && op.index !== undefined)
})

test('a group goes between other groups', () => {
  const layout = { ...manual(), groups: ['g-1', 'g-2', 'g-3'].map((gid) => ({ id: gid, name: gid, collapsed: true })) }
  const s = scene(layout)
  const group = (groupId: string): DragSource => ({ kind: 'group', groupId })
  const edge = (groupId: string, down: number) => {
    const g = s.result.sections.find((section) => section.id === groupId)!
    return { x: 40, y: g.y + g.height * down }
  }
  assert.deepEqual(opAt(s, group('g-3'), edge('g-1', 0.1)), { kind: 'groupMove', groupId: 'g-3', index: 0 })
  assert.deepEqual(opAt(s, group('g-3'), edge('g-2', 0.1)), { kind: 'groupMove', groupId: 'g-3', index: 1 })
  assert.deepEqual(opAt(s, group('g-1'), edge('g-2', 0.9)), { kind: 'groupMove', groupId: 'g-1', index: 1 })
  assert.deepEqual(opAt(s, group('g-1'), edge('g-3', 0.9)), { kind: 'groupMove', groupId: 'g-1', index: 2 })
  for (const down of [0.1, 0.9]) assert.equal(opAt(s, group('g-2'), edge('g-2', down)), null, 'where it is already')
  assert.equal(opAt(s, group('g-1'), inNode(s, 'bot-e', 0.5)), null, 'far from the groups')
  assert.equal(opAt(s, group('g-9'), edge('g-1', 0.1)), null, 'a group that went away')
})

test('the mark shows where it would go: a box on a bot or a head, a line in a gap', () => {
  const s = scene(manual())
  const { x, y, width, height } = nodeIn(s, 'bot-a')
  assert.deepEqual(dropAt(bot('bot-d'), inNode(s, 'bot-a', 0.5), s)?.mark, { kind: 'box', x, y, width, height })
  const line = dropAt(bot('bot-d'), inNode(s, 'bot-b', 0.05), s)?.mark
  assert.ok(line?.kind === 'line' && line.y > y + height && line.y < nodeIn(s, 'bot-b').y && line.x === nodeIn(s, 'bot-b').x)
  const head = dropAt(bot('bot-d'), onHead(s, 'g-2'), s)?.mark
  assert.ok(head?.kind === 'box' && head.y === s.result.sections[1].y && head.width === 300)
})

type Seen = ['start' | 'tap' | 'end', string] | ['move' | 'drop', string, Point]

function pointerDrag({ enabled = true } = {}) {
  const document = new FakeDocument()
  const seen: Seen[] = []
  const state = { enabled }
  const drag = createPointerDrag<string>({
    enabled: () => state.enabled,
    started: (source) => seen.push(['start', source]),
    moved: (source, point) => seen.push(['move', source, point]),
    dropped: (source, point) => seen.push(['drop', source, point]),
    ended: (source) => seen.push(['end', source]),
    tapped: (source) => seen.push(['tap', source]),
  })
  const handle = document.createElement('span')
  drag.attach(asElement(handle), 'a')
  const fire = (type: string, x: number, y: number, more: object = {}) =>
    handle.fire(type, { pointerId: 1, pointerType: 'mouse', button: type === 'pointermove' ? -1 : 0, clientX: x, clientY: y, ...more })
  return { document, seen, state, drag, handle, fire }
}

test('a drag starts after a small move, follows the pointer it captured, and drops once', () => {
  const p = pointerDrag()
  p.fire('pointerdown', 10, 10)
  assert.ok(p.handle.hasPointerCapture(1))
  p.fire('pointermove', 12, 12)
  assert.deepEqual(p.seen, [])
  p.fire('pointermove', 10, 15)
  p.fire('pointermove', 30, 40)
  p.fire('pointerup', 31, 41)
  assert.deepEqual(p.seen, [
    ['start', 'a'], ['move', 'a', { x: 10, y: 15 }], ['move', 'a', { x: 30, y: 40 }], ['drop', 'a', { x: 31, y: 41 }], ['end', 'a'],
  ])
  assert.ok(!p.handle.hasPointerCapture(1))
  p.fire('pointermove', 50, 50)
  p.fire('pointerup', 50, 50)
  assert.equal(p.seen.length, 5)
})

test('a press without a move is a tap, not a drag', () => {
  const p = pointerDrag()
  p.fire('pointerdown', 10, 10)
  p.fire('pointermove', 13, 10)
  p.fire('pointerup', 13, 10)
  assert.deepEqual(p.seen, [['tap', 'a']])
})

test('only the main mouse button, or a pointer that is not a mouse, starts a drag', () => {
  for (const [more, drags] of [
    [{ button: 1 }, false], [{ button: 2 }, false], [{ pointerType: 'touch', button: 0 }, true], [{ pointerType: 'pen', button: 5 }, true],
  ] as const) {
    const p = pointerDrag()
    p.fire('pointerdown', 10, 10, more)
    p.fire('pointermove', 30, 30)
    assert.equal(p.drag.dragging(), drags, JSON.stringify(more))
  }
})

test('while locked nothing starts', () => {
  const p = pointerDrag({ enabled: false })
  p.fire('pointerdown', 10, 10)
  p.fire('pointermove', 30, 30)
  p.fire('pointerup', 30, 30)
  assert.deepEqual([p.seen, p.drag.dragging(), p.handle.hasPointerCapture(1)], [[], false, false])
})

for (const type of ['pointercancel', 'lostpointercapture']) {
  test(`${type} ends a drag without a drop`, () => {
    const p = pointerDrag()
    p.fire('pointerdown', 10, 10)
    p.fire('pointermove', 30, 30)
    p.fire(type, 30, 30)
    p.fire('pointerup', 30, 30)
    assert.deepEqual(p.seen, [['start', 'a'], ['move', 'a', { x: 30, y: 30 }], ['end', 'a']])
  })
}

test('cancel ends a drag without a drop, and says if there was one', () => {
  const p = pointerDrag()
  assert.equal(p.drag.cancel(), false)
  p.fire('pointerdown', 10, 10)
  p.fire('pointermove', 30, 30)
  assert.equal(p.drag.cancel(), true)
  assert.ok(!p.handle.hasPointerCapture(1))
  p.fire('pointerup', 30, 30)
  assert.deepEqual(p.seen.map(([what]) => what), ['start', 'move', 'end'])
})

test('a second pointer neither moves nor ends a drag', () => {
  const p = pointerDrag()
  p.fire('pointerdown', 10, 10)
  p.fire('pointermove', 30, 30)
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) p.fire(type, 90, 90, { pointerId: 2 })
  assert.equal(p.seen.length, 2)
  p.fire('pointerup', 40, 40)
  assert.deepEqual(p.seen.slice(2), [['drop', 'a', { x: 40, y: 40 }], ['end', 'a']])
})

test('where pointers cannot be captured a drag still works', () => {
  const p = pointerDrag()
  Object.assign(p.handle, { setPointerCapture: undefined, releasePointerCapture: undefined })
  p.fire('pointerdown', 10, 10)
  p.fire('pointermove', 30, 30)
  p.fire('pointerup', 30, 30)
  assert.deepEqual(p.seen.map(([what]) => what), ['start', 'move', 'drop', 'end'])
})

test('the panel uses no HTML drag and drop, and no browser dialog', () => {
  for (const file of listFiles('src/panel')) {
    const source = readRepoFile(file)
    assert.doesNotMatch(source, /\bdraggable\b|\bdrag(?:start|over|enter|leave|end)\b|['"]drop['"]|dataTransfer/, file)
    assert.doesNotMatch(source, /\b(?:prompt|confirm|alert)\s*\(/, file)
  }
})
