// The narrow board layout: where each bot and line goes, without a DOM (docs/design.md 6.4).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BoardNode, BoardView, Edge } from '../src/board/layout.ts'
import type { Bot } from '../src/protocol.ts'
import { layoutNarrow, type NarrowLayoutOptions, type NarrowLayoutResult } from '../src/shared/auto-layout.ts'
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

/** Every straight piece of a line keeps out of every box. */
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
