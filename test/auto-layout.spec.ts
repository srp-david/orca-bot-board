// The board layouts, narrow and wide: where each bot and line goes, without a DOM (docs/design.md 6.4).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BoardNode, BoardView, Edge } from '../src/board/layout.ts'
import type { Bot } from '../src/protocol.ts'
import {
  inferredGraphOf, layoutBoard, layoutNarrow, layoutWide, type BoardLayoutResult, type NarrowLayoutOptions, type NarrowLayoutResult,
} from '../src/shared/auto-layout.ts'
import { STRUCTURES, demoBoard } from './panel-fakes.ts'

const WIDTHS = [300, 420]

function bot(id: string, change: Partial<Bot> = {}): Bot {
  return {
    id, name: id, provider: 'codex', paused: false, specialty: '', avatarKey: null, fallback: 'B', home: true,
    counts: { needsYou: 0, inProgress: 0, waiting: 0, planned: 0 }, working: 0, lastActivityAt: null, lastSaid: null,
    ...change,
  }
}

const node = (botId: string, ...children: BoardNode[]): BoardNode => ({ botId, children })

const board = (change: Partial<BoardView>): BoardView => ({
  readOnly: false, mode: 'auto', locked: true, groups: [], ungrouped: [], unplaced: [], edges: [], ...change,
})


const edge = (from: string, to: string, change: Partial<Edge> = {}): Edge => ({
  from, to, kind: 'delegates', score: 3, mutual: false, lastAt: 0, ...change,
})

function botsOf(view: BoardView): Bot[] {
  const ids: string[] = []
  const walk = (n: BoardNode) => {
    ids.push(n.botId)
    n.children.forEach(walk)
  }
  for (const g of view.groups) g.roots.forEach(walk)
  view.ungrouped.forEach(walk)
  return [...ids, ...view.unplaced.map((u) => u.botId)].map((id) => bot(id))
}

const lay = (view: BoardView, options: Partial<NarrowLayoutOptions> = {}, bots = botsOf(view)) =>
  layoutNarrow(view, bots, { width: 300, ...options })

const at = (result: NarrowLayoutResult, botId: string) => {
  const found = result.nodes.filter((n) => n.botId === botId)
  assert.equal(found.length, 1, `${botId} is placed once`)
  return found[0]
}

const order = (result: NarrowLayoutResult) => result.nodes.map((n) => n.botId)

type Box = { x: number; y: number; width: number; height: number }
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

function assertFits(result: NarrowLayoutResult, width: number) {
  for (const [i, a] of result.nodes.entries()) {
    assert.ok(a.width > 0 && a.height > 0, `${a.botId} has a size`)
    assert.ok(a.x >= 0 && a.x + a.width <= width, `${a.botId} is inside the panel: ${a.x} + ${a.width}`)
    assert.ok(a.y >= 0 && a.y + a.height <= result.height, `${a.botId} is inside the height`)
    for (const b of result.nodes.slice(i + 1)) assert.ok(!overlaps(a, b), `${a.botId} and ${b.botId} do not overlap`)
  }
}

for (const scenario of STRUCTURES) {
  for (const width of WIDTHS) {
    test(`${scenario} at ${width}px: every bot is placed once, inside the panel, over no other`, () => {
      const { view, snapshot } = demoBoard(scenario)
      const result = layoutNarrow(view, snapshot.bots, { width })
      assert.deepEqual(order(result).sort(), snapshot.bots.map((b) => b.id).sort())
      assertFits(result, width)
    })
  }
}

test('every structure fits at every width a panel may have', () => {
  for (const scenario of STRUCTURES) {
    const { view, snapshot } = demoBoard(scenario)
    for (let width = 200; width <= 640; width += 4) assertFits(layoutNarrow(view, snapshot.bots, { width }), width)
  }
})

test('a tree is one bot a row, children right under their parent, one step further in', () => {
  const { view, snapshot, id } = demoBoard('layered')
  const result = layoutNarrow(view, snapshot.bots, { width: 300 })
  const rows = [...result.nodes].sort((a, b) => a.y - b.y).map((n) => [snapshot.bots.find((b) => b.id === n.botId)!.name, n.depth])
  assert.deepEqual(rows, [
    ['hub', 0], ['lead-1', 1], ['worker-1', 2], ['worker-2', 2], ['lead-2', 1], ['worker-3', 2], ['worker-4', 2],
  ])
  assert.equal(at(result, id('lead-1')).x - at(result, id('hub')).x, 14)
  assert.equal(at(result, id('worker-1')).x - at(result, id('lead-1')).x, 14)
})

test('past depth 6 a step is smaller, and however deep the tree, a bot keeps room inside the panel', () => {
  let chain = node('d60')
  for (let d = 59; d >= 0; d--) chain = node(`d${d}`, chain)
  const result = lay(board({ ungrouped: [chain] }), { width: 420 })
  assert.equal(at(result, 'd6').x - at(result, 'd5').x, 14)
  assert.equal(at(result, 'd7').x - at(result, 'd6').x, 6)
  assertFits(result, 420)
  const narrow = lay(board({ ungrouped: [chain] }))
  assert.ok(at(narrow, 'd60').width >= 100)
  assertFits(narrow, 300)
})

test('auto: siblings go decisions first, then working, then the rest, each by name and then id', () => {
  const bots = [
    bot('1', { name: 'b' }), bot('2', { name: 'a', working: 1 }),
    bot('3', { name: 'z', counts: { needsYou: 1, inProgress: 0, waiting: 0, planned: 0 } }),
    bot('5', { name: 'a' }), bot('4', { name: 'a' }), bot('0'),
  ]
  const view = board({ ungrouped: [node('0', ...['1', '2', '3', '5', '4'].map((id) => node(id)))] })
  assert.deepEqual(order(lay(view, {}, bots)), ['0', '3', '2', '4', '5', '1'])
  const byId = new Map(bots.map((b) => [b.id, b]))
  assert.deepEqual(order(layoutNarrow(view, byId, { width: 300 })), ['0', '3', '2', '4', '5', '1'])
})

test('manual: siblings stay in the order that was saved', () => {
  const bots = [bot('r'), bot('b'), bot('a', { working: 1 })]
  const view = board({ mode: 'manual', ungrouped: [node('r', node('b'), node('a'))] })
  assert.deepEqual(order(lay(view, {}, bots)), ['r', 'b', 'a'])
})

function assertCrossesNoBox(result: NarrowLayoutResult, points: readonly { x: number; y: number }[]) {
  for (const [i, p] of points.slice(1).entries()) {
    const q = points[i]
    const piece = { x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), width: Math.abs(p.x - q.x), height: Math.abs(p.y - q.y) }
    for (const n of result.nodes) assert.ok(!overlaps(piece, n), `${n.botId} is crossed`)
  }
}

test('a main hierarchy line goes from each parent to each child at right angles, through no box', () => {
  const { view, snapshot, id } = demoBoard('layered')
  const result = layoutNarrow(view, snapshot.bots, { width: 300 })
  const expected = [
    ['hub', 'lead-1'], ['hub', 'lead-2'], ['lead-1', 'worker-1'], ['lead-1', 'worker-2'], ['lead-2', 'worker-3'], ['lead-2', 'worker-4'],
  ]
  assert.deepEqual(
    result.primaryEdges.map((e) => `${e.from} ${e.to}`).sort(),
    expected.map(([a, b]) => `${id(a)} ${id(b)}`).sort(),
  )
  for (const line of result.primaryEdges) {
    const parent = at(result, line.from)
    const child = at(result, line.to)
    const [first, last] = [line.points[0], line.points.at(-1)!]
    assert.deepEqual([first.y, last.x], [parent.y + parent.height, child.x])
    assert.ok(last.y > child.y && last.y < child.y + child.height)
    for (const [i, p] of line.points.slice(1).entries()) assert.ok(p.x === line.points[i].x || p.y === line.points[i].y)
    assertCrossesNoBox(result, line.points)
    assert.match(line.d, /^M[\d. ]+( L[\d. ]+)+$/)
  }
})

const inline = (result: NarrowLayoutResult) => result.secondaryEdges.filter((e) => e.inlinePair)

for (const width of WIDTHS) {
  test(`mesh at ${width}px: two bots that hand work to each other share a row, joined by a two-way line`, () => {
    const { view, snapshot, id } = demoBoard('mesh')
    const result = layoutNarrow(view, snapshot.bots, { width })
    const pairs = [['bot-a', 'bot-b'], ['bot-c', 'bot-d']]
    for (const [left, right] of pairs) {
      const [a, b] = [at(result, id(left)), at(result, id(right))]
      assert.deepEqual([a.y, a.depth, a.width, a.height], [b.y, b.depth, b.width, b.height])
      assert.ok(a.x + a.width < b.x)
      const line = inline(result).find((e) => e.from === id(left) && e.to === id(right))!
      assert.equal(line.mutual, true)
      const middle = a.y + a.height / 2
      assert.deepEqual(line.points, [{ x: a.x + a.width, y: middle }, { x: b.x, y: middle }])
    }
    assert.equal(inline(result).length, 2)
    assert.equal(result.secondaryEdges.length, 5, 'the other mutual lines are still drawn')
    assert.ok(result.secondaryEdges.every((e) => e.mutual))
    const alone = at(result, id('bot-e'))
    assert.ok(!result.nodes.some((n) => n !== alone && n.y === alone.y))
  })
}

const mutual = (a: string, b: string) => edge(a, b, { mutual: true })
const roots = (...ids: string[]) => ids.map((id) => node(id))

test('auto: a bot pairs with its first mutual partner that is still alone, in sibling order', () => {
  const view = board({ ungrouped: roots('a', 'b', 'c', 'd'), edges: [mutual('a', 'd'), mutual('a', 'c'), mutual('b', 'c')] })
  const result = lay(view)
  assert.deepEqual(order(result), ['a', 'c', 'b', 'd'])
  assert.equal(at(result, 'a').y, at(result, 'c').y)
  assert.notEqual(at(result, 'b').y, at(result, 'd').y)
})

test('a pair below a parent is on one row too, each with its own children under it', () => {
  const view = board({
    ungrouped: [node('r', node('a', node('a1'), node('a2')), node('b', node('b1')))],
    edges: [mutual('a', 'b')],
  })
  const result = lay(view)
  assert.deepEqual(order(result), ['r', 'a', 'b', 'a1', 'a2', 'b1'])
  assert.equal(at(result, 'a').y, at(result, 'b').y)
  assertFits(result, 300)
  for (const line of result.primaryEdges) assertCrossesNoBox(result, line.points)
})

test('mutual bots that are not siblings are not paired: a two-way line in the margin joins them', () => {
  const view = board({ ungrouped: [node('r', node('a')), node('s', node('b'))], edges: [mutual('a', 'b')] })
  const result = lay(view)
  assert.notEqual(at(result, 'a').y, at(result, 'b').y)
  assert.deepEqual(result.secondaryEdges.map((e) => [e.from, e.to, e.mutual, e.inlinePair]), [['a', 'b', true, false]])
})

test('manual: only neighbours in the saved order are paired; others keep their place and are joined in the margin', () => {
  const view = (edges: Edge[]) => board({ mode: 'manual', ungrouped: roots('a', 'b', 'c'), edges })
  const apart = lay(view([mutual('a', 'c')]))
  assert.deepEqual(order(apart), ['a', 'b', 'c'])
  assert.equal(new Set(apart.nodes.map((n) => n.y)).size, 3)
  assert.deepEqual(apart.secondaryEdges.map((e) => [e.mutual, e.inlinePair]), [[true, false]])
  const beside = lay(view([mutual('c', 'b')]))
  assert.deepEqual(order(beside), ['a', 'b', 'c'])
  assert.equal(at(beside, 'b').y, at(beside, 'c').y)
  const [line] = beside.secondaryEdges
  assert.deepEqual([line.from, line.points[0].x], ['c', at(beside, 'c').x], 'the line still starts at the bot it is from')
})

test('a relation between two rows is an arc in the right margin, inside the panel', () => {
  const { view, snapshot, id } = demoBoard('layered')
  const result = layoutNarrow(view, snapshot.bots, { width: 300 })
  assert.equal(result.secondaryEdges.length, 1)
  const [line] = result.secondaryEdges
  assert.deepEqual([line.from, line.to, line.kind, line.mutual, line.inlinePair], [id('worker-3'), id('hub'), 'asks', false, false])
  const rightOf = (botId: string) => at(result, botId).x + at(result, botId).width
  assert.equal(line.points[0].x, rightOf(line.from))
  assert.equal(line.points.at(-1)!.x, rightOf(line.to))
  assert.match(line.d, / C/)
  const xs = [...line.d.matchAll(/([\d.]+) [\d.]+/g)].map((m) => Number(m[1]))
  assert.ok(Math.min(...xs) >= 0 && Math.max(...xs) <= 300)
})

test('an arc of the left bot of a pair leaves between the rows, so it does not run over the right one', () => {
  const view = board({ ungrouped: roots('a', 'b', 'c'), edges: [mutual('a', 'b'), edge('a', 'c')] })
  const result = lay(view)
  const arc = result.secondaryEdges.find((e) => e.to === 'c')!
  assert.equal(arc.points[0].y, at(result, 'a').y)
  assertCrossesNoBox(result, arc.points.slice(0, 3))
})

test('a relation the main hierarchy already shows is no secondary line; any other between the two is', () => {
  const view = board({
    mode: 'manual',
    ungrouped: [node('a', node('b')), node('c')],
    edges: [edge('a', 'b'), edge('b', 'a', { kind: 'asks' }), edge('c', 'b')],
  })
  assert.deepEqual(lay(view).secondaryEdges.map((e) => `${e.from}${e.to} ${e.kind}`), ['ba asks', 'cb delegates'])
})

test('secondary lines can be turned off', () => {
  const { view, snapshot } = demoBoard('mesh')
  const result = layoutNarrow(view, snapshot.bots, { width: 300, showSecondaryEdges: false })
  assert.deepEqual([result.secondaryEdges, result.secondaryEdgesHiddenCount], [[], 0])
  assert.equal(new Set(result.nodes.map((n) => n.y)).size, 3, 'the pairs stay where they are')
})

const star = (count: number) => board({
  mode: 'manual',
  ungrouped: roots('hub', ...Array.from({ length: count }, (_, i) => `b${i}`)),
  edges: Array.from({ length: count }, (_, i) => edge('hub', `b${i}`)),
})

test('eight secondary lines are all drawn; over eight only those of the selected bot, and the rest are counted', () => {
  const eight = lay(star(8))
  assert.deepEqual([eight.secondaryEdges.length, eight.secondaryEdgesHiddenCount], [8, 0])
  assert.ok(eight.secondaryEdges.every((e) => !e.clippedByLimit))
  const nine = lay(star(9))
  assert.deepEqual([nine.secondaryEdges.length, nine.secondaryEdgesHiddenCount], [0, 9])
  const one = lay(star(9), { selectedBotId: 'b4' })
  assert.deepEqual(one.secondaryEdges.map((e) => [e.from, e.to, e.clippedByLimit]), [['hub', 'b4', true]])
  assert.equal(one.secondaryEdgesHiddenCount, 8)
  assert.equal(lay(star(9), { selectedBotId: 'hub' }).secondaryEdges.length, 9, 'all of the selected bot')
})

test('a line to a bot that is not on the board is not drawn', () => {
  assert.deepEqual(lay(board({ mode: 'manual', ungrouped: roots('a'), edges: [edge('a', 'gone')] })).secondaryEdges, [])
})

const kinds = (result: NarrowLayoutResult) => result.sections.map((s) => [s.kind, s.nodes.map((n) => n.botId)])

test('the inferred graph has the bots in the order drawn: by state and name, pairs together, those with no relation last', () => {
  const mutual = { kind: 'asks', mutual: true, primary: false } as const
  const graph = {
    structure: 'mixed' as const,
    edges: [
      { ...edge('a', 'd', mutual), ...mutual }, { ...edge('d', 'a', mutual), ...mutual },
      { ...edge('b', 'y'), primary: true }, { ...edge('b', 'x'), primary: true },
    ],
  }
  const bots = [bot('0', { name: 'zero', working: 1 }), bot('y', { name: 'same' }), bot('x', { name: 'same' }), bot('d'), bot('c'), bot('b'), bot('a')]
  assert.deepEqual(inferredGraphOf({ bots, graph }).bots, ['a', 'd', 'b', 'x', 'y', '0', 'c'])
})

test('manual: groups in their order, then the bots of no group, then the unplaced ones with the parent they may have', () => {
  const view = board({
    mode: 'manual',
    groups: [
      { id: 'g-2', name: '운영', collapsed: false, roots: [node('a', node('b'))] },
      { id: 'g-1', name: '개발', collapsed: false, roots: [] },
    ],
    ungrouped: [node('c')],
    unplaced: [{ botId: 'd', suggestedParent: 'a' }, { botId: 'e', suggestedParent: null }],
  })
  const result = lay(view)
  assert.deepEqual(kinds(result), [['group', ['a', 'b']], ['group', []], ['ungrouped', ['c']], ['unplaced', ['d', 'e']]])
  assert.deepEqual(result.sections.map((s) => [s.id, s.title]), [['g-2', '운영'], ['g-1', '개발'], ['ungrouped', ''], ['unplaced', '']])
  assert.deepEqual(result.sections.at(-1)!.unplaced, view.unplaced)
  assert.deepEqual(result.nodes.map((n) => [n.botId, n.sectionId]), [['a', 'g-2'], ['b', 'g-2'], ['c', 'ungrouped'], ['d', 'unplaced'], ['e', 'unplaced']])
  assertFits(result, 300)
})

test('sections follow one another, and hold their own bots under a heading', () => {
  const view = board({
    mode: 'manual',
    groups: [{ id: 'g-1', name: 'x', collapsed: false, roots: [node('a')] }],
    ungrouped: [node('b')],
    unplaced: [{ botId: 'c', suggestedParent: null }],
  })
  const result = lay(view)
  let y = 0
  for (const s of result.sections) {
    assert.ok(s.y >= y)
    assert.ok(s.headerHeight > 0)
    for (const n of s.nodes) assert.ok(n.y >= s.y + s.headerHeight && n.y + n.height <= s.y + s.height)
    y = s.y + s.height
  }
  assert.equal(result.height, y)
})

test('a folded group is its heading only: its bots and their lines are not drawn', () => {
  const view = board({
    mode: 'manual',
    groups: [{ id: 'g-1', name: 'x', collapsed: true, roots: [node('a', node('b'))] }],
    ungrouped: [node('c')],
    edges: [edge('c', 'b')],
  })
  const result = lay(view)
  const [folded] = result.sections
  assert.deepEqual([folded.collapsed, folded.nodes, folded.botCount, folded.height], [true, [], 2, folded.headerHeight])
  assert.deepEqual(order(result), ['c'])
  assert.deepEqual([result.primaryEdges, result.secondaryEdges], [[], []])
})

test('auto: bots with no relation and no child are in a section of their own at the end, sorted too', () => {
  const { view, snapshot, id } = demoBoard('isolated')
  const result = layoutNarrow(view, snapshot.bots, { width: 300 })
  assert.deepEqual(kinds(result), [
    ['ungrouped', ['bot-c', 'bot-d', 'hub', 'bot-a', 'bot-b'].map(id)],
    ['isolated', ['bot-e', 'bot-f', 'bot-g'].map(id)],
  ])
  assert.equal(result.sections[0].headerHeight, 0, 'the body of an automatic board has no heading')
  assert.ok(result.sections[1].headerHeight > 0)
})

test('auto: with no relation at all every bot is in the isolated section', () => {
  const { view, snapshot } = demoBoard('flat')
  const result = layoutNarrow(view, snapshot.bots, { width: 300 })
  assert.deepEqual(result.sections.map((s) => [s.kind, s.nodes.length]), [['isolated', snapshot.bots.length]])
})

test('auto: a root with a child is not isolated, whatever relations there are', () => {
  assert.deepEqual(kinds(lay(board({ ungrouped: [node('a', node('b')), node('c')] }))), [['ungrouped', ['a', 'b']], ['isolated', ['c']]])
})

test('manual: a bot without a relation stays where it was put', () => {
  assert.deepEqual(kinds(lay(board({ mode: 'manual', ungrouped: roots('b', 'a') }))), [['ungrouped', ['b', 'a']]])
})

test('no bots: no sections, no height', () => {
  const result = lay(board({}))
  assert.deepEqual([result.sections, result.nodes, result.height], [[], [], 0])
})

test('room is kept under a bot for its card: below its row, left of the margin, over no bot', () => {
  const view = board({ ungrouped: [node('a', node('a1')), node('b')], edges: [mutual('a', 'b')] })
  const plain = lay(view)
  const open = lay(view, { card: { botId: 'b', height: 100 } })
  const row = at(open, 'b')
  const { card } = open
  assert.ok(card !== null && card.botId === 'b' && card.height === 100)
  assert.ok(card.y >= row.y + row.height && card.x === at(open, 'a').x && card.x + card.width <= 300)
  for (const n of open.nodes) assert.ok(!overlaps(card, n), n.botId)
  assert.ok(open.height > plain.height)
  assertFits(open, 300)
  assert.equal(lay(view, { card: { botId: 'gone', height: 100 } }).card, null)
  assert.equal(plain.card, null)
})

function twoHundred(shape: 'tree' | 'star' | 'flat'): { view: BoardView; bots: Bot[] } {
  const ids = Array.from({ length: 200 }, (_, i) => `b${i}`)
  const bots = ids.map((id, i) => bot(id, { working: i % 3, counts: { needsYou: i % 7 === 0 ? 1 : 0, inProgress: 0, waiting: 0, planned: 0 } }))
  const children = new Map<string, BoardNode[]>()
  const nodes = ids.map((id) => ({ botId: id, children: children.set(id, []).get(id)! }))
  const ungrouped: BoardNode[] = []
  for (const [i, n] of nodes.entries()) {
    const parent = shape === 'tree' ? Math.floor((i - 1) / 5) : 0
    if (i === 0 || shape === 'flat') ungrouped.push(n)
    else children.get(ids[parent])!.push(n)
  }
  // 500 relations, as many as are kept (design 5.2), among them many mutual ones.
  const edges = Array.from({ length: 500 }, (_, i) =>
    edge(ids[(i * 7) % 200], ids[(i * 13 + 1) % 200], { mutual: i % 2 === 0, kind: i % 3 === 0 ? 'asks' : 'delegates' }))
  return { view: board({ ungrouped, edges }), bots }
}

for (const shape of ['tree', 'star', 'flat'] as const) {
  for (const width of WIDTHS) {
    test(`200 bots (${shape}) at ${width}px are laid out within 16ms, over nothing and inside the panel`, (t) => {
      const { view, bots } = twoHundred(shape)
      const options = { width, selectedBotId: 'b0' }
      for (let i = 0; i < 50; i++) layoutNarrow(view, bots, options)
      const times = Array.from({ length: 21 }, () => {
        const start = performance.now()
        layoutNarrow(view, bots, options)
        return performance.now() - start
      }).sort((a, b) => a - b)
      t.diagnostic(`median ${times[10].toFixed(3)}ms, worst ${times[20].toFixed(3)}ms`)
      assert.ok(times[10] < 16, `median ${times[10]}ms`)
      const result = layoutNarrow(view, bots, options)
      assert.equal(result.nodes.length, 200)
      assertFits(result, width)
    })
  }
}

const WIDE_WIDTHS = [420, 480, 800]

const layWide = (view: BoardView, options: Partial<NarrowLayoutOptions> = {}, bots = botsOf(view)) =>
  layoutWide(view, bots, { width: 480, ...options })

function rowsOf(result: BoardLayoutResult): string[][] {
  const tops = [...new Set(result.nodes.map((n) => n.y))].sort((a, b) => a - b)
  return tops.map((top) => result.nodes.filter((n) => n.y === top).sort((a, b) => a.x - b.x).map((n) => n.botId))
}

/** What AC-1 of issue 18 asks: nothing over anything else, and all of a section under its own heading. */
function assertApart(result: BoardLayoutResult, width: number) {
  assertFits(result, width)
  let below = 0
  for (const s of result.sections) {
    assert.ok(s.y >= below, `${s.id} starts under the section before it`)
    below = s.y + s.height
    const card = result.card !== null && s.nodes.some((n) => n.botId === result.card!.botId) ? [{ ...result.card, sectionId: s.id }] : []
    for (const box of [...result.nodes.filter((n) => n.sectionId === s.id), ...card]) {
      assert.ok(box.y >= s.y + s.headerHeight && box.y + box.height <= below, `${box.botId} is in ${s.id}, under its heading`)
    }
  }
  assert.ok(below <= result.height)
  const { card } = result
  if (card === null) return
  assert.ok(card.width > 0 && card.x >= 0 && card.x + card.width <= width, 'the card is inside the panel')
  for (const n of result.nodes) assert.ok(!overlaps(card, n), `the card is not over ${n.botId}`)
}

test('the layout is narrow under 420px and wide from there on, and says which it is', () => {
  const { view, snapshot } = demoBoard('hub')
  for (const [width, layout] of [[300, 'narrow'], [419, 'narrow'], [420, 'wide'], [800, 'wide']] as const) {
    const options = { width, selectedBotId: snapshot.bots[0].id, card: { botId: snapshot.bots[0].id, height: 90 } }
    const result = layoutBoard(view, snapshot.bots, options)
    assert.equal(result.layout, layout, `${width}px`)
    assert.deepEqual(result, (layout === 'wide' ? layoutWide : layoutNarrow)(view, snapshot.bots, options))
  }
  assert.equal(layoutNarrow(view, snapshot.bots, { width: 800 }).layout, 'narrow')
  assert.equal(layoutWide(view, snapshot.bots, { width: 300 }).layout, 'wide')
})

test('the width of the panel decides which layout it is; the bots fit the width of the graph in it', () => {
  for (const scenario of STRUCTURES) {
    const { snapshot, view } = demoBoard(scenario)
    const lay = (width: number, panelWidth?: number) => layoutBoard(view, snapshot.bots, { width, panelWidth })
    assert.deepEqual(lay(395, 419), layoutNarrow(view, snapshot.bots, { width: 395 }))
    for (const [width, panelWidth] of [[396, 420], [381, 420], [456, 480], [776, 800]]) {
      assert.deepEqual(lay(width, panelWidth), layoutWide(view, snapshot.bots, { width }), `${width}px in ${panelWidth}px`)
    }
    assert.deepEqual([lay(419).layout, lay(420).layout, lay(420, 419).layout], ['narrow', 'wide', 'narrow'])
  }
})

for (const width of [396, 381]) {
  test(`a graph of ${width}px in a panel of 420px has two bots across, over nothing and inside it, whichever card is open`, () => {
    const flat = board({ ungrouped: ['a', 'b', 'c'].map((id) => node(id)) })
    const { nodes: [a, b, c] } = layoutBoard(flat, botsOf(flat), { width, panelWidth: 420 })
    assert.ok(a.y === b.y && a.y < c.y && b.x + b.width <= width)
    const boards = [...STRUCTURES.map((scenario) => {
      const { snapshot, view } = demoBoard(scenario)
      return { view, bots: snapshot.bots }
    }), { view: manySections(), bots: botsOf(manySections()) }]
    for (const { view, bots } of boards) {
      for (const open of [null, ...bots]) {
        assertApart(layoutBoard(view, bots, { width, panelWidth: 420, card: open === null ? null : { botId: open.id, height: 120 } }), width)
      }
    }
  })
}

test('wide: roots are above, each step down the hierarchy is a layer under them', () => {
  const { view, snapshot } = demoBoard('layered')
  const result = layoutWide(view, snapshot.bots, { width: 800 })
  const names = rowsOf(result).map((row) => row.map((botId) => snapshot.bots.find((b) => b.id === botId)!.name))
  assert.deepEqual(names, [['hub'], ['lead-1', 'lead-2'], ['worker-1', 'worker-2', 'worker-3'], ['worker-4']])
  assert.deepEqual(rowsOf(result).map((row) => row.map((botId) => at(result, botId).depth)), [[0], [1, 1], [2, 2, 2], [2]])
})

test('wide: two bots fit across at 420px and 480px, three or four at 800px, and the rest go to the next line', () => {
  const view = board({ ungrouped: [node('r', ...['a', 'b', 'c', 'd', 'e'].map((id) => node(id)))] })
  for (const [width, across] of [[420, [2]], [480, [2]], [800, [3, 4]]] as const) {
    const [, ...rows] = rowsOf(layWide(view, { width }))
    assert.ok((across as readonly number[]).includes(rows[0].length), `${rows[0].length} at ${width}px`)
    assert.deepEqual(rows.flat(), ['a', 'b', 'c', 'd', 'e'])
  }
})

const manySections = (): BoardView => board({
  mode: 'manual',
  groups: [
    { id: 'g-1', name: 'x', collapsed: false, roots: [node('a', node('a1'), node('a2'), node('a3')), node('b', node('b1', node('b2')))] },
    { id: 'g-2', name: 'y', collapsed: true, roots: [node('c', node('c1'))] },
    { id: 'g-3', name: 'z', collapsed: false, roots: [] },
  ],
  ungrouped: [node('d', node('d1')), node('e')],
  unplaced: [{ botId: 'u', suggestedParent: 'a' }, { botId: 'v', suggestedParent: null }, { botId: 'w', suggestedParent: 'd' }],
  edges: [edge('a', 'd', { mutual: true }), edge('a1', 'a2', { mutual: true }), edge('b2', 'a'), edge('d1', 'a3', { kind: 'asks' })],
})

test('wide: the sections and their headings are those of the narrow layout, a folded group is its heading only', () => {
  const view = manySections()
  const named = ({ sections }: BoardLayoutResult) => sections.map(({ kind, id, title, collapsed, botCount, headerHeight, unplaced, nodes }) =>
    ({ kind, id, title, collapsed, botCount, headerHeight, unplaced, bots: nodes.map((n) => n.botId).sort() }))
  assert.deepEqual(named(layWide(view)), named(lay(view)))
  const [, folded] = layWide(view).sections
  assert.deepEqual([folded.nodes, folded.height], [[], folded.headerHeight])
  for (const scenario of STRUCTURES) {
    const { view, snapshot } = demoBoard(scenario)
    assert.deepEqual(named(layoutWide(view, snapshot.bots, { width: 800 })), named(layoutNarrow(view, snapshot.bots, { width: 300 })))
  }
})

test('wide: manual siblings, and the unplaced bots, stay in their order', () => {
  const result = layWide(manySections())
  const [group] = result.sections
  assert.deepEqual(group.nodes.map((n) => n.botId), ['a', 'b', 'a1', 'a2', 'a3', 'b1', 'b2'])
  assert.deepEqual(result.sections.at(-1)!.nodes.map((n) => n.botId), ['u', 'v', 'w'])
})

for (const width of [419, ...WIDE_WIDTHS]) {
  test(`at ${width}px nothing is over anything else, and every bot is in its section and in the panel`, () => {
    for (const scenario of STRUCTURES) {
      const { view, snapshot } = demoBoard(scenario)
      const result = layoutBoard(view, snapshot.bots, { width })
      assert.deepEqual(order(result).sort(), snapshot.bots.map((b) => b.id).sort())
      assertApart(result, width)
    }
    assertApart(layoutBoard(manySections(), botsOf(manySections()), { width }), width)
  })
}

for (const width of WIDE_WIDTHS) {
  test(`wide at ${width}px: the open card has room right under the line of its bot, whichever bot it is`, () => {
    const boards = [
      ...STRUCTURES.map((scenario) => demoBoard(scenario)).map(({ view, snapshot }) => ({ view, bots: snapshot.bots })),
      { view: manySections(), bots: botsOf(manySections()) },
    ]
    for (const { view, bots } of boards) {
      const plain = layWide(view, { width }, bots)
      for (const { botId } of plain.nodes) {
        const open = layWide(view, { width, selectedBotId: botId, card: { botId, height: 140 } }, bots)
        const { card } = open
        assert.ok(card !== null && card.botId === botId && card.height === 140)
        assertApart(open, width)
        const own = at(open, botId)
        const under = open.nodes.filter((n) => n.y > own.y).map((n) => n.y)
        assert.ok(card.y >= own.y + own.height && under.every((y) => y >= card.y + card.height))
        assert.ok(open.height > plain.height + 140)
        assert.deepEqual(rowsOf(open), rowsOf(plain), 'no bot changes its line')
      }
      assert.equal(layWide(view, { width, card: { botId: 'gone', height: 140 } }, bots).card, null)
    }
  })

  test(`wide at ${width}px: a hierarchy line goes from under each parent to the top of each child at right angles, through no box`, () => {
    const trees = [
      ...STRUCTURES.map((scenario) => demoBoard(scenario)).map(({ view, snapshot }) => ({ view, bots: snapshot.bots })),
      { view: manySections(), bots: botsOf(manySections()) },
      { view: twoHundred('tree').view, bots: twoHundred('tree').bots },
      { view: twoHundred('star').view, bots: twoHundred('star').bots },
    ]
    for (const { view, bots } of trees) {
      const result = layWide(view, { width }, bots)
      const expected: string[] = []
      const walk = (n: BoardNode) => n.children.forEach((c) => (expected.push(`${n.botId} ${c.botId}`), walk(c)))
      view.groups.filter((g) => !g.collapsed).forEach((g) => g.roots.forEach(walk))
      view.ungrouped.forEach(walk)
      assert.deepEqual(result.primaryEdges.map((e) => `${e.from} ${e.to}`).sort(), expected.sort())
      for (const { from, to, points, d } of result.primaryEdges) {
        const [parent, child] = [at(result, from), at(result, to)]
        assert.deepEqual(points[0], { x: parent.x + parent.width / 2, y: parent.y + parent.height })
        assert.deepEqual(points.at(-1), { x: child.x + child.width / 2, y: child.y })
        for (const [i, p] of points.slice(1).entries()) assert.ok(p.x === points[i].x || p.y === points[i].y, 'at right angles')
        for (const p of points) assert.ok(p.x >= 0 && p.x <= width)
        assertCrossesNoBox(result, points)
        assert.match(d, /^M[\d. ]+( L[\d. ]+)+$/)
      }
    }
  })
}

test('wide: lines of two parents over one gap turn at heights of their own', () => {
  const view = board({ mode: 'manual', ungrouped: [node('p', node('p1'), node('p2')), node('q', node('q1'))] })
  const result = layWide(view, { width: 800 })
  const turnOf = (to: string) => result.primaryEdges.find((e) => e.to === to)!.points[1].y
  assert.equal(turnOf('p1'), turnOf('p2'))
  assert.notEqual(turnOf('p1'), turnOf('q1'))
})

function assertPair(result: BoardLayoutResult, left: string, right: string) {
  const [a, b] = [at(result, left), at(result, right)]
  assert.deepEqual([a.y, a.height, a.depth, a.sectionId], [b.y, b.height, b.depth, b.sectionId])
  assert.equal(b.x - (a.x + a.width), 24)
  assert.ok(!result.nodes.some((n) => n.y === a.y && n.x > a.x && n.x < b.x), 'nothing between')
  const lines = inline(result).filter((e) => [e.from, e.to].includes(left) && [e.from, e.to].includes(right))
  assert.ok(lines.length > 0, `${left} and ${right} are joined`)
  for (const { points } of lines) {
    assert.equal(points.length, 2)
    assert.equal(points[0].y, points[1].y)
    assert.deepEqual(points.map((p) => p.x).sort((x, y) => x - y), [a.x + a.width, b.x])
  }
}

for (const width of WIDE_WIDTHS) {
  test(`wide mesh at ${width}px: two bots that hand work to each other are side by side, joined by a two-way line`, () => {
    const { view, snapshot, id } = demoBoard('mesh')
    const result = layoutWide(view, snapshot.bots, { width })
    for (const [left, right] of [['bot-a', 'bot-b'], ['bot-c', 'bot-d']]) {
      assertPair(result, id(left), id(right))
      assert.deepEqual([at(result, id(left)).partner, at(result, id(right)).partner], [id(right), id(left)])
    }
    assert.equal(result.secondaryEdges.length, 5, 'the other mutual lines are still drawn')
    assertApart(result, width)
  })

  test(`wide at ${width}px, auto: two mutual bots of one layer are side by side also under different parents`, () => {
    const view = board({
      ungrouped: [node('r', node('a'), node('x1'), node('x2')), node('s', node('b'), node('y1'), node('y2'))],
      edges: [mutual('a', 'b')],
    })
    const result = layWide(view, { width })
    assertPair(result, 'a', 'b')
    assert.equal(at(result, 'a').partner, 'b')
    assertApart(result, width)
    for (const line of result.primaryEdges) assertCrossesNoBox(result, line.points)
  })

  test(`wide at ${width}px, manual: only neighbours in the saved order under one parent are paired, and stay on one line`, () => {
    const view = (edges: Edge[]) => board({
      mode: 'manual', ungrouped: [node('r', node('a'), node('b'), node('c'), node('d')), node('s', node('e'))], edges,
    })
    const apart = layWide(view([mutual('a', 'c'), mutual('d', 'e')]), { width })
    assert.deepEqual(order(apart), ['r', 's', 'a', 'b', 'c', 'd', 'e'])
    assert.deepEqual(apart.secondaryEdges.map((e) => [e.mutual, e.inlinePair]), [[true, false], [true, false]])
    assert.ok(apart.nodes.every((n) => n.partner === null))
    const beside = layWide(view([mutual('c', 'b'), mutual('s', 'r')]), { width })
    assert.deepEqual(order(beside), ['r', 's', 'a', 'b', 'c', 'd', 'e'])
    assertPair(beside, 'b', 'c')
    assertPair(beside, 'r', 's')
    const [line] = beside.secondaryEdges
    assert.deepEqual([line.from, line.points[0].x], ['c', at(beside, 'c').x], 'the line still starts at the bot it is from')
    assertApart(beside, width)
  })
}

test('wide: mutual bots that come to stand next to each other are joined there, pair or not', () => {
  const view = board({ ungrouped: roots('a', 'b', 'c'), edges: [mutual('a', 'b'), mutual('b', 'c')] })
  const result = layWide(view, { width: 800 })
  assert.deepEqual(rowsOf(result), [['a', 'b', 'c']])
  assertPair(result, 'a', 'b')
  assertPair(result, 'b', 'c')
})

test('wide: mutual bots of different layers are joined in the margin', () => {
  const view = board({ ungrouped: [node('r', node('a', node('b')))], edges: [mutual('r', 'b')] })
  assert.deepEqual(layWide(view).secondaryEdges.map((e) => [e.from, e.to, e.mutual, e.inlinePair]), [['r', 'b', true, false]])
})

test('wide: a relation that is not between neighbours goes over the lines of bots into the margin, through no box', () => {
  for (const width of WIDE_WIDTHS) {
    for (const { view, bots } of [
      ...STRUCTURES.map((scenario) => demoBoard(scenario)).map(({ view, snapshot }) => ({ view, bots: snapshot.bots })),
      { view: manySections(), bots: botsOf(manySections()) },
    ]) {
      const result = layWide(view, { width }, bots)
      assert.equal(result.secondaryEdges.length, layoutNarrow(view, bots, { width: 300 }).secondaryEdges.length)
      for (const { from, to, points, d, inlinePair } of result.secondaryEdges) {
        const xs = [...d.matchAll(/([0-9.]+) [0-9.]+/g)].map((m) => Number(m[1]))
        assert.ok(Math.min(...xs) >= 0 && Math.max(...xs) <= width, d)
        for (const [botId, end] of [[from, points[0]], [to, points.at(-1)!]] as const) {
          const n = at(result, botId)
          assert.ok(end.x >= n.x && end.x <= n.x + n.width && end.y >= n.y && end.y <= n.y + n.height, `${d} touches its bot`)
        }
        if (inlinePair) continue
        const turn = points.findIndex((p) => p.x === Math.max(...points.map((q) => q.x)))
        assert.ok(result.nodes.every((n) => n.x + n.width <= points[turn].x), 'the curve is right of every bot')
        assert.equal(points[turn + 1].x, points[turn].x, 'and ends there too')
        assertCrossesNoBox(result, points.slice(0, turn + 1))
        assertCrossesNoBox(result, points.slice(turn + 1))
      }
    }
  }
})

test('wide: the rules of the secondary lines are those of the narrow layout', () => {
  const wide = (count: number, options: Partial<NarrowLayoutOptions> = {}) => layWide(star(count), options)
  assert.deepEqual([wide(8).secondaryEdges.length, wide(8).secondaryEdgesHiddenCount], [8, 0])
  assert.deepEqual([wide(9).secondaryEdges.length, wide(9).secondaryEdgesHiddenCount], [0, 9])
  const one = wide(9, { selectedBotId: 'b4' })
  assert.deepEqual(one.secondaryEdges.map((e) => [e.from, e.to, e.clippedByLimit]), [['hub', 'b4', true]])
  assert.equal(one.secondaryEdgesHiddenCount, 8)
  const { view, snapshot } = demoBoard('mesh')
  const off = layoutWide(view, snapshot.bots, { width: 800, showSecondaryEdges: false })
  assert.deepEqual([off.secondaryEdges, off.secondaryEdgesHiddenCount], [[], 0])
  assert.deepEqual(off.nodes, layoutWide(view, snapshot.bots, { width: 800 }).nodes, 'the pairs stay where they are')
  const shown = board({
    mode: 'manual', ungrouped: [node('a', node('b')), node('c')], edges: [edge('a', 'b'), edge('b', 'a', { kind: 'asks' }), edge('c', 'b')],
  })
  assert.deepEqual(layWide(shown).secondaryEdges.map((e) => `${e.from}${e.to} ${e.kind}`), ['ba asks', 'cb delegates'])
})

const layers = (result: BoardLayoutResult) => {
  const found: string[][] = []
  for (const n of result.nodes) (found[n.depth] ??= []).push(n.botId)
  return found
}

test('wide, auto: a bot goes among its siblings to where its relations to the layer above are', () => {
  const view = board({ ungrouped: [node('r', node('a'), node('b'), node('c')), node('s')], edges: [edge('s', 'a')] })
  assert.deepEqual(layers(layWide(view, { width: 1200 })), [['r', 's'], ['b', 'c', 'a']])
  assert.deepEqual(layers(layWide(view, { width: 1200, showSecondaryEdges: false })), [['r', 's'], ['b', 'c', 'a']], 'drawn or not')
})

test('wide, auto: a bot goes among its siblings to where its relations to the layer below are', () => {
  const view = board({ ungrouped: [node('r', node('a'), node('b'), node('c', node('c1')), node('d', node('d1')))], edges: [edge('a', 'd1')] })
  assert.deepEqual(layers(layWide(view, { width: 1200 })), [['r'], ['c', 'b', 'a', 'd'], ['c1', 'd1']])
})

test('wide, auto: the children follow their parents, whatever order they had, so no hierarchy line crosses another', () => {
  const view = board({ ungrouped: [node('p', node('y'), node('z2', node('a'))), node('q', node('x'), node('z1', node('b')))] })
  assert.deepEqual(layers(layWide(view)), [['p', 'q'], ['y', 'z2', 'x', 'z1'], ['a', 'b']])
  const moved = board({ ungrouped: [node('t'), node('p', node('p1')), node('q', node('q1'))], edges: [edge('t', 'q1'), edge('q', 'p1')] })
  const [above, below] = layers(layWide(moved, { width: 1200 }))
  assert.deepEqual(below.map((id) => id[0]), above.filter((id) => id !== 't'))
})

test('wide, auto: when parents are put in another order their children go with them', () => {
  const view = board({
    ungrouped: [node('p', node('p1')), node('q', node('q1')), node('t', node('t1'), node('t2'))], edges: [edge('p', 't1'), edge('p', 't2')],
  })
  assert.deepEqual(layers(layWide(view, { width: 1200 })), [['q', 'p', 't'], ['q1', 'p1', 't1', 't2']])
})

test('wide, auto: bots that relations pull alike stand by name', () => {
  const view = board({ ungrouped: [node('r', node('a'), node('b', node('x'))), node('s')], edges: [edge('s', 'a'), edge('a', 'x')] })
  assert.deepEqual(layers(layWide(view, { width: 1200 }))[1], ['a', 'b'])
})

test('wide, auto: the left one of a pair is the one whose parent is more to the left', () => {
  const view = board({ ungrouped: [node('p', node('z')), node('q', node('a'))], edges: [mutual('a', 'z')] })
  const result = layWide(view)
  assert.deepEqual(layers(result), [['p', 'q'], ['z', 'a']])
  assertPair(result, 'z', 'a')
  const below = board({
    ungrouped: [node('p', node('z')), node('q', node('a', node('a1'), node('a2')))], edges: [mutual('a', 'z'), edge('z', 'a1'), edge('z', 'a2')],
  })
  assert.deepEqual(layers(layWide(below)), [['p', 'q'], ['z', 'a'], ['a1', 'a2']], 'whatever the layer below pulls')
})

test('wide: unplaced bots are never a pair, and a line of them is as high as a suggested parent needs', () => {
  const unplaced = (suggestedParent: string | null) => board({
    mode: 'manual', ungrouped: roots('r'), unplaced: [{ botId: 'u', suggestedParent }, { botId: 'v', suggestedParent: null }], edges: [mutual('u', 'v')],
  })
  const [plain, suggested] = [layWide(unplaced(null)), layWide(unplaced('r'))]
  assert.deepEqual(plain.secondaryEdges.map((e) => e.inlinePair), [false])
  for (const id of ['u', 'v']) {
    assert.equal(at(plain, id).height, at(plain, 'r').height)
    assert.equal(at(suggested, id).height, at(plain, id).height + 18)
  }
})

test('wide, auto: where relations say nothing the order is decisions, working, name and id', () => {
  const bots = [
    bot('1', { name: 'b' }), bot('2', { name: 'a', working: 1 }),
    bot('3', { name: 'z', counts: { needsYou: 1, inProgress: 0, waiting: 0, planned: 0 } }),
    bot('5', { name: 'a' }), bot('4', { name: 'a' }), bot('0'),
  ]
  const view = board({ ungrouped: [node('0', ...['1', '2', '3', '5', '4'].map((id) => node(id)))] })
  assert.deepEqual(layers(layWide(view, {}, bots)), [['0'], ['3', '2', '4', '5', '1']])
  const deeper = board({ ungrouped: [node('0', node('1'), node('2'), node('3'), node('5', node('4')))] })
  assert.deepEqual(layers(layWide(deeper, {}, bots)), [['0'], ['3', '2', '5', '1'], ['4']], 'also next to one with children')
})

test('wide, auto: a pair stays together while the others are put in order', () => {
  const view = board({
    ungrouped: [node('p', node('a'), node('b'), node('c')), node('q', node('d'), node('e')), node('s')],
    edges: [mutual('a', 'd'), edge('s', 'b'), edge('s', 'e'), edge('p', 'e')],
  })
  const result = layWide(view, { width: 1600 })
  assert.deepEqual(layers(result), [['p', 's', 'q'], ['c', 'b', 'a', 'd', 'e']])
  assertPair(result, 'a', 'd')
  const apart = board({
    ungrouped: [node('p', node('a')), node('q', node('m1'), node('m2')), node('s', node('z'))], edges: [mutual('a', 'z')],
  })
  assert.deepEqual(layers(layWide(apart, { width: 1600 }))[1], ['a', 'z', 'm1', 'm2'], 'not inside another family')
})

test('wide, manual: no relation changes the saved order', () => {
  const ungrouped = [node('r', node('c'), node('a', node('a2'), node('a1')), node('b')), node('s', node('d')), node('q')]
  const edges = [edge('s', 'c'), edge('q', 'a2'), edge('b', 'a1'), edge('d', 'r'), mutual('c', 'b'), mutual('q', 'r'), mutual('b', 'd')]
  for (const width of WIDE_WIDTHS) {
    assert.deepEqual(layers(layWide(board({ mode: 'manual', ungrouped, edges }), { width })), [['r', 's', 'q'], ['c', 'a', 'b', 'd'], ['a2', 'a1']])
  }
})

for (const width of WIDE_WIDTHS) {
  test(`wide at ${width}px: every structure and many sections, whichever card is open, over nothing and the same each time`, () => {
    for (const { view, bots } of [
      ...(['large', ...STRUCTURES] as const).map((scenario) => demoBoard(scenario)).map(({ view, snapshot }) => ({ view, bots: snapshot.bots })),
      { view: manySections(), bots: botsOf(manySections()) },
    ]) {
      const once = layWide(view, { width, selectedBotId: bots[0].id, card: { botId: bots[0].id, height: 300 } }, bots)
      assertApart(once, width)
      assert.deepEqual(layWide(view, { width, selectedBotId: bots[0].id, card: { botId: bots[0].id, height: 300 } }, bots), once)
    }
  })
}

test('every structure fits at every width from the threshold on', () => {
  for (const scenario of STRUCTURES) {
    const { view, snapshot } = demoBoard(scenario)
    for (let width = 400; width <= 1400; width += 7) assertApart(layoutBoard(view, snapshot.bots, { width }), width)
  }
})

function twoHundredMutual(): { view: BoardView; bots: Bot[] } {
  const { view, bots } = twoHundred('tree')
  return { bots, view: { ...view, edges: view.edges.map((e) => ({ ...e, mutual: true })) } }
}

function twoHundredManual(): { view: BoardView; bots: Bot[] } {
  const { view, bots } = twoHundred('tree')
  const [{ children }] = view.ungrouped
  const groups = children.slice(0, 3).map((root, i) => ({ id: `g-${i}`, name: 'x', collapsed: false, roots: [root] }))
  return { bots, view: { ...view, mode: 'manual', groups, ungrouped: [{ botId: 'b0', children: children.slice(3) }] } }
}

const demoLarge = (): { view: BoardView; bots: Bot[] } => {
  const { view, snapshot } = demoBoard('large')
  return { view, bots: snapshot.bots }
}

for (const [shape, make] of [
  ['200 bots (tree)', () => twoHundred('tree')], ['200 bots (star)', () => twoHundred('star')], ['200 bots (flat)', () => twoHundred('flat')],
  ['200 bots (mesh)', twoHundredMutual], ['200 bots (manual)', twoHundredManual], ['the large demo', demoLarge],
] as const) {
  for (const width of WIDE_WIDTHS) {
    test(`wide: ${shape} at ${width}px laid out within 16ms, over nothing and inside the panel`, (t) => {
      const { view, bots } = make()
      const options = { width, selectedBotId: bots[0].id }
      for (let i = 0; i < 50; i++) layoutWide(view, bots, options)
      const times = Array.from({ length: 21 }, () => {
        const start = performance.now()
        layoutWide(view, bots, options)
        return performance.now() - start
      }).sort((a, b) => a - b)
      t.diagnostic(`median ${times[10].toFixed(3)}ms, worst ${times[20].toFixed(3)}ms`)
      assert.ok(times[10] <= 16, `median ${times[10]}ms`)
      const result = layoutWide(view, bots, options)
      assert.equal(result.nodes.length, bots.length)
      assert.deepEqual(result, layoutWide(view, [...bots].reverse(), options), 'the same whatever order the bots come in')
      assertApart(result, width)
    })
  }
}
