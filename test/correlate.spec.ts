// Items of one job spread over several bots (docs/design.md 6.6): what links them, and how sure that is.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { correlateItems } from '../src/model/correlate.ts'
import type { CorrelationConfidence, Flow, Item } from '../src/protocol.ts'

const AT = 1_800_000_000_000
const OLD = AT - 24 * 60 * 60_000

const item = (uid: string, change: Partial<Item> = {}): Item => ({
  uid, number: 0, botId: `bot of ${uid}`, title: '', status: 'in_progress', chat: { id: `chat of ${uid}`, kind: 'chat', title: '' }, madeByBotId: null,
  question: null, wait: null, links: [], lastActivityAt: OLD, createdAt: OLD, related: [], ...change,
})

const link = (kind: Item['links'][number]['kind'], ref: string) => ({ links: [{ kind, ref }] })

type Pair = [string, string, CorrelationConfidence]

/** Every pair once, smaller uid first. Fails when one side has the link and the other has not, or has another confidence. */
function pairsOf(items: readonly Item[], flows: readonly Flow[] = []): Pair[] {
  const found = correlateItems(items, flows)
  const sides = [...found].flatMap(([uid, { related, confidence }]) => {
    assert.ok(related.length > 0, `${uid} has an entry only when it has links`)
    assert.equal(new Set(related).size, related.length, `${uid} has each link once`)
    assert.deepEqual(Object.keys(confidence).sort(), [...related].sort(), `${uid} has a confidence for each link, and for no other`)
    return related.map((other): Pair => [uid, other, confidence[other]!])
  })
  for (const [a, b, confidence] of sides) {
    assert.notEqual(a, b, 'no item is linked to itself')
    assert.equal(found.get(b)?.confidence[a], confidence, `${a} and ${b} agree`)
  }
  return sides.filter(([a, b]) => a < b).sort((x, y) => (x.join() < y.join() ? -1 : 1))
}

test('AC-3: items with the same PR link are linked high, whatever the case and the spaces around it', () => {
  const items = [
    item('a', link('pr', 'https://example.test/Team/repo/pull/7')),
    item('b', link('pr', ' https://EXAMPLE.test/team/repo/pull/7 ')),
    item('c', link('pr', 'https://example.test/team/repo/pull/7')),
    item('d', link('pr', 'https://example.test/team/repo/pull/8')),
    item('e', link('url', 'https://example.test/team/repo/pull/7')),
  ]
  assert.deepEqual(pairsOf(items), [['a', 'b', 'high'], ['a', 'c', 'high'], ['b', 'c', 'high']])
})

test('AC-3: a PR link with nothing in it links nothing, and one item with the same link twice is not linked to itself', () => {
  assert.deepEqual(pairsOf([item('a', link('pr', '')), item('b', link('pr', '  '))]), [])
  assert.deepEqual(pairsOf([item('a', { links: [{ kind: 'pr', ref: 'x' }, { kind: 'pr', ref: 'X' }] })]), [])
})

test('AC-3: items with the same dispatch link are linked high; letter case tells dispatches apart', () => {
  const items = [
    item('a', link('dispatch', 'ctx_Ab1')), item('b', link('dispatch', ' ctx_Ab1')), item('c', link('dispatch', 'ctx_aB1')),
    item('d', link('dispatch', ' ')), item('e', link('dispatch', '')), item('f', link('pr', 'ctx_Ab1')), item('g', link('automation', 'ctx_Ab1')),
  ]
  assert.deepEqual(pairsOf(items), [['a', 'b', 'high']])
})

const MADE_AT = AT - 60 * 60_000
const WITHIN = 120_000

const madeFor = (change: Partial<Item> = {}) => item('made', { botId: 'other', madeByBotId: 'maker', createdAt: MADE_AT, ...change })
const makers = (change: Partial<Item> = {}) => item('source', { botId: 'maker', ...change })

test('AC-3: an item made for another bot is linked medium to what the maker had made or touched within two minutes', () => {
  for (const gap of [0, 1, WITHIN, -WITHIN]) {
    assert.deepEqual(pairsOf([madeFor(), makers({ createdAt: MADE_AT + gap })]), [['made', 'source', 'medium']], `made ${gap}ms apart`)
    assert.deepEqual(pairsOf([madeFor(), makers({ lastActivityAt: MADE_AT + gap })]), [['made', 'source', 'medium']], `touched ${gap}ms apart`)
  }
  for (const gap of [WITHIN + 1, -WITHIN - 1]) {
    assert.deepEqual(pairsOf([madeFor(), makers({ createdAt: MADE_AT + gap, lastActivityAt: MADE_AT + gap })]), [], `${gap}ms apart`)
  }
})

test('AC-3: made for itself, by nobody, by a bot that has no such item, or in no chat, an item is not linked', () => {
  const near = { createdAt: MADE_AT, lastActivityAt: MADE_AT }
  assert.deepEqual(pairsOf([madeFor({ botId: 'maker' }), makers(near)]), [])
  assert.deepEqual(pairsOf([madeFor({ madeByBotId: null }), makers(near)]), [])
  assert.deepEqual(pairsOf([madeFor(), makers({ ...near, botId: 'third' })]), [])
  assert.deepEqual(pairsOf([madeFor(), makers({ ...near, chat: { id: '', kind: 'chat', title: '' } })]), [])
})

test('AC-3: a time that is not known is near nothing', () => {
  assert.deepEqual(pairsOf([madeFor({ createdAt: 0 }), makers({ createdAt: 0, lastActivityAt: 0 })]), [])
  assert.deepEqual(pairsOf([madeFor({ createdAt: 0 }), makers({ createdAt: 60_000, lastActivityAt: 60_000 })]), [])
  assert.deepEqual(pairsOf([madeFor({ createdAt: 60_000 }), makers({ createdAt: 0, lastActivityAt: 0 })]), [])
})

const bot = (botId: string): Flow['from'] => ({ kind: 'bot', botId })
const mail = (itemNumbers: number[], from: Flow['from'], to: Flow['to'] = { kind: 'run' }): Flow => ({
  id: `mail ${itemNumbers.join()}`, at: AT, kind: 'status', from, to, subject: '', firstLine: '', itemNumbers,
})

test('AC-3: mail that names two items links them medium, each of either bot it goes between', () => {
  const items = [
    item('a', { number: 1, botId: 'x' }), item('b', { number: 2, botId: 'y' }), item('c', { number: 2, botId: 'x' }),
    item('d', { number: 1, botId: 'z' }), item('e', { number: 3, botId: 'y' }),
  ]
  assert.deepEqual(pairsOf(items, [mail([1, 2], bot('x'), bot('y'))]), [['a', 'b', 'medium'], ['a', 'c', 'medium']])
  assert.deepEqual(pairsOf(items, [mail([1, 2], { kind: 'worker' }, bot('x'))]), [['a', 'c', 'medium']])
  assert.deepEqual(pairsOf(items, [mail([1, 2, 3], bot('x'), bot('y'))]), [
    ['a', 'b', 'medium'], ['a', 'c', 'medium'], ['a', 'e', 'medium'], ['b', 'e', 'medium'], ['c', 'e', 'medium'],
  ])
  assert.deepEqual(pairsOf(items, [mail([1, 2], bot('y'), { kind: 'run' })]), [], 'neither bot has number 1')
})

test('AC-3: mail that names one number, or the same one twice, links nothing: two bots may each have that number', () => {
  const items = [item('a', { number: 5, botId: 'x' }), item('b', { number: 5, botId: 'y' })]
  for (const numbers of [[], [5], [5, 5], [5, 6]]) assert.deepEqual(pairsOf(items, [mail(numbers, bot('x'), bot('y'))]), [], numbers.join())
})

test('AC-3: mail between no bots links items only by numbers that one item alone has', () => {
  const unknown: Flow['from'] = { kind: 'unknown' }
  const items = [item('a', { number: 1 }), item('b', { number: 2 }), item('c', { number: 3 }), item('d', { number: 3 })]
  assert.deepEqual(pairsOf(items, [mail([1, 2, 3], unknown, unknown)]), [['a', 'b', 'medium']])
})

const NAMED = [item('other', { number: 42 }), item('third', { number: 4 })]

for (const [title, linked] of [
  ['#42', true], ['follow up of #42', true], ['(#42) again', true], ['#1 and #42', true], ['후속#42', true], ['see #42, then', true],
  ['item 42', true], ['Item  42', true], ['redo ITEM 42.', true], ['#042', true],
  ['42', false], ['v#42', false], ['_#42', false], ['#42a', false], ['#420', false], ['##x 42', false], ['# 42', false],
  ['item42', false], ['items 42', false], ['item 420', false], ['myitem 42', false], ['item 42x', false], ['#-42', false],
] as const) {
  test(`AC-3: a title "${title}" ${linked ? 'links low to' : 'says nothing of'} item 42`, () => {
    assert.deepEqual(pairsOf([item('named', { number: 1, title }), ...NAMED]), linked ? [['named', 'other', 'low']] : [])
  })
}

test('AC-3: a title links every number it names, but not its own, nor one that no item has', () => {
  const items = [item('a', { number: 7, title: '#7 #4, item 42 #42 and #99 #0' }), item('zero'), item('same', { number: 7 }), ...NAMED]
  assert.deepEqual(pairsOf(items), [['a', 'other', 'low'], ['a', 'third', 'low']])
})

test('AC-3: a title that names a number several bots have links each of them', () => {
  const items = [item('a', { number: 1, title: 'after #42' }), item('b', { number: 42, botId: 'x' }), item('c', { number: 42, botId: 'y' })]
  assert.deepEqual(pairsOf(items), [['a', 'b', 'low'], ['a', 'c', 'low']])
})
