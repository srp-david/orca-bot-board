// Relation evidence, aggregation and inference rules (docs/design.md 5.2, 6.2, 6.3), at the
// relations.ts seam: evidenceFrom(raw), ingest(state, evidence, now), infer(state, botIds, now).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInboxMessage, RawItem } from '../src/model/guards.ts'
import {
  emptyRelationsState,
  evidenceFrom,
  infer,
  ingest,
  type Evidence,
  type RelationsState,
} from '../src/model/relations.ts'
import type { RawInput } from '../src/model/snapshot.ts'
import { loadRaw } from './snapshot-fixtures.ts'

const T0 = 1_790_845_200_000
const DAY = 86_400_000

const botId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

/** The demo `hub` reads, with bot names and their home chat handles. */
function hubReads() {
  const { raw } = loadRaw('hub')
  const bots = raw.bots!.data!.bots
  const id = (name: string) => bots.find((b) => b.name === name)!.id
  const handle = (name: string) => `orca_session_id:${raw.chats![id(name)]!.data!.chats.find((c) => c.home)!.id}`
  return { raw, id, handle }
}

function mail(sequence: number, type: string, from: string, to: string, payload: string | null = null): RawInboxMessage {
  return {
    id: `msg_${String(sequence).padStart(6, '0')}`,
    sequence,
    type,
    from_handle: from,
    to_handle: to,
    created_at: new Date(T0).toISOString(),
    subject: `subject-${sequence}`,
    body: `body-${sequence}`,
    payload,
    thread_id: null,
    priority: 'normal',
    run_id: 'run_0001',
  }
}

/** `raw` with its inbox replaced by `messages`. */
function withInbox(raw: RawInput, messages: RawInboxMessage[]): RawInput {
  return { ...raw, inbox: { data: { count: messages.length, messages }, lastOkAt: T0, error: null } }
}

/** `raw` with no items, and then `items` listed under their owner bots. */
function withItems(raw: RawInput, items: { owner: string; item: RawItem }[]): RawInput {
  const lists: NonNullable<RawInput['items']> = {}
  for (const id of raw.bots!.data!.bots.map((b) => b.id)) {
    lists[id] = { data: { botId: id, botName: null, counts: {}, items: [] }, lastOkAt: T0, error: null }
  }
  for (const { owner, item } of items) lists[owner]!.data!.items.push(item)
  return { ...raw, items: lists }
}

function item(uid: string, number: number, madeBy: string | null): RawItem {
  return {
    uid, number, status: 'planned', title: `title-${number}`, owner: null, chat: null,
    madeBy: madeBy === null ? null : { botId: madeBy, name: null },
    question: null, wait: null, links: [], createdAt: T0, lastActivityAt: T0, updatedAt: T0,
  }
}

/** Delegation and ask scores between two bots, one way, as `infer` reads them back from a state. */
function scoreOf(state: RelationsState, from: string, to: string) {
  const p = state.pairs[`${from}|${to}`]
  return p === undefined ? null : { delegates: p.delegates, asks: p.asks }
}

// --- Counting mail once (AC-4) -------------------------------------------------------------------

test('the same inbox read twice counts each mail once', () => {
  const { raw, id, handle } = hubReads()
  const reads = withInbox(raw, [mail(1, 'handoff', handle('hub'), handle('bot-a')), mail(2, 'status', handle('bot-a'), handle('hub'))])
  const once = ingest(emptyRelationsState(), evidenceFrom(reads), T0)
  const twice = ingest(once, evidenceFrom(reads), T0)
  assert.deepEqual(scoreOf(twice, id('hub'), id('bot-a')), { delegates: 4, asks: 0 })
  assert.deepEqual(twice, once)
})

test('overlapping reads count the shared mail once', () => {
  const { raw, id, handle } = hubReads()
  const all = [1, 2, 3, 4, 5].map((s) => mail(s, 'handoff', handle('hub'), handle('bot-b')))
  const first = ingest(emptyRelationsState(), evidenceFrom(withInbox(raw, all.slice(0, 3))), T0)
  const second = ingest(first, evidenceFrom(withInbox(raw, all.slice(1, 5))), T0)
  assert.deepEqual(scoreOf(second, id('hub'), id('bot-b')), { delegates: 15, asks: 0 })
  assert.equal(second.lastSequence, 5)
})

test('a read listing the same mail twice counts it once', () => {
  const { raw, id, handle } = hubReads()
  const m = mail(7, 'question', handle('bot-c'), handle('bot-d'))
  const state = ingest(emptyRelationsState(), evidenceFrom(withInbox(raw, [m, m])), T0)
  assert.deepEqual(scoreOf(state, id('bot-c'), id('bot-d')), { delegates: 0, asks: 1 })
})

test('mail at or below the last counted sequence is not counted, even when it arrives later', () => {
  const { raw, id, handle } = hubReads()
  const newer = withInbox(raw, [mail(9, 'handoff', handle('hub'), handle('bot-c')), mail(8, 'handoff', handle('hub'), handle('bot-c'))])
  const older = withInbox(raw, [mail(8, 'handoff', handle('hub'), handle('bot-c')), mail(3, 'handoff', handle('hub'), handle('bot-d'))])
  const state = ingest(ingest(emptyRelationsState(), evidenceFrom(newer), T0), evidenceFrom(older), T0 + 1000)
  assert.deepEqual(scoreOf(state, id('hub'), id('bot-c')), { delegates: 6, asks: 0 })
  assert.equal(scoreOf(state, id('hub'), id('bot-d')), null)
  assert.equal(state.lastSequence, 9)
})

test('an item made by another bot counts once, however often it is read', () => {
  const { raw, id } = hubReads()
  const reads = withInbox(withItems(raw, [
    { owner: id('bot-e'), item: item('00000000-0000-4000-8000-00000000aa01', 41, id('hub')) },
    { owner: id('bot-e'), item: item('00000000-0000-4000-8000-00000000aa01', 41, id('hub')) },
    { owner: id('bot-e'), item: item('00000000-0000-4000-8000-00000000aa02', 42, id('bot-e')) },
    { owner: id('bot-e'), item: item('00000000-0000-4000-8000-00000000aa03', 43, null) },
  ]), [])
  const once = ingest(emptyRelationsState(), evidenceFrom(reads), T0)
  const again = ingest(once, evidenceFrom(reads), T0 + DAY)
  assert.deepEqual(scoreOf(once, id('hub'), id('bot-e')), { delegates: 3, asks: 0 })
  assert.equal(scoreOf(once, id('bot-e'), id('bot-e')), null)
  assert.deepEqual(again.pairs, once.pairs)
  assert.equal(again.seenItems.length, 1)
})

// --- Decay, dropping and the pair limit (AC-7) ----------------------------------------------------

/** Evidence of `points` delegation from bot `from` to bot `to`, as one mail each. */
function handoffs(list: [from: number, to: number, points: number][], firstSequence = 1): Evidence {
  return {
    lastSequence: firstSequence + list.length - 1,
    mails: list.map(([from, to, points], i) => ({ sequence: firstSequence + i, from: botId(from), to: botId(to), kind: 'delegates', points })),
    items: [],
  }
}

const NO_EVIDENCE: Evidence = { lastSequence: null, mails: [], items: [] }

test('scores halve every 7 days, in what infer reports and in what new evidence adds to', () => {
  const bots = [botId(1), botId(2)]
  const state = ingest(emptyRelationsState(), handoffs([[1, 2, 4]]), T0)
  assert.equal(infer(state, bots, T0 + 7 * DAY).edges[0].score, 2)
  assert.equal(infer(state, bots, T0 + 14 * DAY).edges[0].score, 1)
  const later = ingest(state, handoffs([[1, 2, 3]], 2), T0 + 7 * DAY)
  assert.deepEqual(later.pairs[`${botId(1)}|${botId(2)}`], { delegates: 5, asks: 0, lastAt: T0 + 7 * DAY })
  assert.equal(infer(later, bots, T0 + 14 * DAY).edges[0].score, 2.5)
})

test('a pair whose decayed score falls below 0.25 is dropped, and infer no longer shows it', () => {
  // 3 points: 3 × 2^(−25/7) ≈ 0.252 stays, 3 × 2^(−26/7) ≈ 0.229 goes.
  const bots = [botId(1), botId(2)]
  const state = ingest(emptyRelationsState(), handoffs([[1, 2, 3]]), T0)
  assert.equal(Object.keys(ingest(state, NO_EVIDENCE, T0 + 25 * DAY).pairs).length, 1)
  assert.deepEqual(ingest(state, NO_EVIDENCE, T0 + 26 * DAY).pairs, {})
  assert.equal(infer(state, bots, T0 + 25 * DAY).edges.length, 1)
  assert.deepEqual(infer(state, bots, T0 + 26 * DAY), { edges: [], structure: 'flat' })
  // 4 points are exactly 0.25 after 28 days and stay; a millisecond later they are below it and go.
  const four = ingest(emptyRelationsState(), handoffs([[1, 2, 4]]), T0)
  assert.equal(Object.keys(ingest(four, NO_EVIDENCE, T0 + 28 * DAY).pairs).length, 1)
  assert.deepEqual(ingest(four, NO_EVIDENCE, T0 + 28 * DAY + 1).pairs, {})
  assert.equal(infer(four, bots, T0 + 28 * DAY).edges[0].score, 0.25)
  assert.deepEqual(infer(four, bots, T0 + 28 * DAY + 1).edges, [])
})

test('over 500 pairs, the smallest go first, and between equal ones the lower pair key goes first', () => {
  const list: [number, number, number][] = []
  for (let from = 1; from <= 30 && list.length < 499; from++) {
    for (let to = 1; to <= 30 && list.length < 499; to++) if (from !== to) list.push([from, to, 5])
  }
  // Two weakest pairs with equal scores; the one with the lower key is dropped.
  list.push([41, 42, 1], [40, 42, 1])
  const state = ingest(emptyRelationsState(), handoffs(list), T0)
  assert.equal(Object.keys(state.pairs).length, 500)
  assert.equal(state.pairs[`${botId(40)}|${botId(42)}`], undefined)
  assert.notEqual(state.pairs[`${botId(41)}|${botId(42)}`], undefined)
  // A new, stronger pair pushes out the weakest that is left.
  const next = ingest(state, handoffs([[50, 51, 2]], 600), T0)
  assert.equal(Object.keys(next.pairs).length, 500)
  assert.equal(next.pairs[`${botId(41)}|${botId(42)}`], undefined)
  assert.notEqual(next.pairs[`${botId(50)}|${botId(51)}`], undefined)
})

test('over 500 pairs, two worth the same through decayed scores tie, and the lower pair key goes', () => {
  // 40 to 42 and 41 to 42 start at 1; a day on, 4 more delegation, and 2 delegation and 2 questions:
  // both are worth 1·d + 4, the least of 501 pairs.
  const others: [number, number, number][] = []
  for (let from = 1; from <= 30 && others.length < 499; from++) {
    for (let to = 1; to <= 30 && others.length < 499; to++) if (from !== to) others.push([from, to, 5])
  }
  const first = ingest(emptyRelationsState(), handoffs([[40, 42, 1], [41, 42, 1]]), T0)
  const more = handoffs([...others, [40, 42, 4], [41, 42, 2]], 3)
  more.mails.push({ sequence: 1000, from: botId(41), to: botId(42), kind: 'asks', points: 2 })
  more.lastSequence = 1000
  const state = ingest(first, more, T0 + DAY)
  assert.equal(Object.keys(state.pairs).length, 500)
  assert.equal(state.pairs[`${botId(40)}|${botId(42)}`], undefined)
  assert.notEqual(state.pairs[`${botId(41)}|${botId(42)}`], undefined)
})

test('the pair limit and dropping weigh scores decayed to now, not as stored', () => {
  const list: [number, number, number][] = []
  for (let to = 2; to <= 501; to++) list.push([1, to, 2])
  const old = ingest(emptyRelationsState(), handoffs(list), T0)
  assert.equal(Object.keys(old.pairs).length, 500)
  // Stored, each old pair is 2 and outweighs a new 1; fourteen days later each is worth 0.5, so
  // the new pair stays and the old pair with the lowest key goes.
  const next = ingest(old, handoffs([[600, 601, 1]], 1000), T0 + 14 * DAY)
  assert.equal(Object.keys(next.pairs).length, 500)
  assert.notEqual(next.pairs[`${botId(600)}|${botId(601)}`], undefined)
  assert.equal(next.pairs[`${botId(1)}|${botId(2)}`], undefined)
  assert.notEqual(next.pairs[`${botId(1)}|${botId(3)}`], undefined)
})

// --- Choosing the main hierarchy (design 6.2) and the structure name (design 6.3) ------------------

type Points = [from: number, to: number, points: number, kind?: 'asks']

/**
 * `infer` at `now` on evidence that came in `steps`, each at its own time, with each edge written
 * `from->to kind[ mutual][ primary]` by bot number.
 */
function inferSteps(steps: [at: number, list: Points[]][], now: number, bots = 9) {
  const ids = Array.from({ length: bots }, (_, i) => botId(i + 1))
  let state = emptyRelationsState()
  let sequence = 0
  for (const [at, list] of steps) {
    const mails = list.map(([from, to, points, kind]) => ({ sequence: ++sequence, from: botId(from), to: botId(to), kind: kind ?? 'delegates', points }))
    state = ingest(state, { lastSequence: sequence, mails, items: [] }, at)
  }
  const { edges, structure } = infer(state, ids, now)
  const n = (id: string) => ids.indexOf(id) + 1
  return {
    edges: edges.map((e) => `${n(e.from)}->${n(e.to)} ${e.kind}${e.mutual ? ' mutual' : ''}${e.primary ? ' primary' : ''}`),
    structure,
  }
}

/** `infer` on fresh evidence. */
const inferNumbered = (list: Points[], bots = 9) => inferSteps([[T0, list]], T0, bots)

test('a bot whose two strongest delegators tie gets no parent', () => {
  assert.deepEqual(inferNumbered([[1, 3, 3], [2, 3, 3]]).edges, ['1->3 delegates', '2->3 delegates'])
  assert.deepEqual(inferNumbered([[1, 3, 4], [2, 3, 3]]).edges, ['1->3 delegates primary', '2->3 delegates'])
})

test('a pair that would close a cycle stays a secondary line', () => {
  assert.deepEqual(inferNumbered([[1, 2, 6], [2, 3, 5], [3, 1, 4]]).edges, [
    '1->2 delegates primary',
    '2->3 delegates primary',
    '3->1 delegates',
  ])
})

test('both ways at least 2 and within 30% of the larger is mutual; otherwise the net decides', () => {
  assert.deepEqual(inferNumbered([[1, 2, 10], [2, 1, 7]]).edges, ['1->2 delegates mutual'])
  assert.deepEqual(inferNumbered([[1, 2, 10], [2, 1, 6]]).edges, ['1->2 delegates primary'])
  assert.deepEqual(inferNumbered([[1, 2, 3], [2, 1, 2]]).edges, ['1->2 delegates'])
  assert.deepEqual(inferNumbered([[1, 2, 4], [2, 1, 2]]).edges, ['1->2 delegates primary'])
  assert.deepEqual(inferNumbered([[1, 2, 1]]).edges, ['1->2 delegates'])
  assert.deepEqual(inferNumbered([[2, 1, 3], [1, 2, 3]]).edges, ['1->2 delegates mutual'])
})

// Scores are decayed and summed in floating point. A rule's boundary that holds in exact numbers
// holds here too, and two scores decayed alike keep their verdict as time goes on.

test('10 against 7 (exactly 30%) stays a mutual pair while both decay alike', () => {
  for (const days of [0, 1, 2, 5]) {
    assert.deepEqual(inferSteps([[T0, [[1, 2, 10], [2, 1, 7]]]], T0 + days * DAY).edges, ['1->2 delegates mutual'], `${days} days on`)
  }
})

test('10 against 6.9 (just over 30%) is not mutual, and the net makes a parent', () => {
  assert.deepEqual(inferNumbered([[1, 2, 10], [2, 1, 6.9]]).edges, ['1->2 delegates primary'])
  assert.deepEqual(inferSteps([[T0, [[1, 2, 10], [2, 1, 6.9]]]], T0 + 2 * DAY).edges, ['1->2 delegates primary'])
})

test('a net of exactly 2 reached through decayed scores makes a parent', () => {
  // 1 each way, then two days on 4 and 2 more: (1·d + 4) − (1·d + 2) = 2.
  const steps: [number, Points[]][] = [[T0, [[1, 2, 1], [2, 1, 1]]], [T0 + 2 * DAY, [[1, 2, 4], [2, 1, 2]]]]
  assert.deepEqual(inferSteps(steps, T0 + 2 * DAY).edges, ['1->2 delegates primary'])
})

test('two delegators whose nets are equal through decayed scores tie, and the bot gets no parent', () => {
  // 1 to 3: (1·d + 4) − (1·d + 2) = 2; 2 to 3: 2.
  const steps: [number, Points[]][] = [[T0, [[1, 3, 1], [3, 1, 1]]], [T0 + 2 * DAY, [[1, 3, 4], [3, 1, 2], [2, 3, 2]]]]
  assert.deepEqual(inferSteps(steps, T0 + 2 * DAY).edges, ['1->3 delegates', '2->3 delegates'])
})

test('equal nets through decayed scores go into the hierarchy in bot id order, so the cycle breaks at the same place', () => {
  // Each net is 3: 1 to 2, 2 to 3 as (1·d + 4) − (1·d + 1), 3 to 1. Taken child by child (1, 2, 3),
  // 2 to 3 is the one that would close the cycle.
  const steps: [number, Points[]][] = [[T0, [[2, 3, 1], [3, 2, 1]]], [T0 + DAY, [[1, 2, 3], [2, 3, 4], [3, 2, 1], [3, 1, 3]]]]
  assert.deepEqual(inferSteps(steps, T0 + DAY).edges, ['1->2 delegates primary', '2->3 delegates', '3->1 delegates primary'])
})

/**
 * Which end each `kind` line between demo bots `bot-a` and `bot-b` starts from, `low` or `high` by
 * bot id, every day from the last mail's day to day 14. Mail is read on its `day` through
 * evidenceFrom and ingest, as the worker reads it.
 */
function lineSources(steps: [day: number, list: [type: string, from: 'low' | 'high', to: 'low' | 'high'][]][], kind: 'delegates' | 'asks') {
  const { raw, id, handle } = hubReads()
  const [low, high] = ['bot-a', 'bot-b'].sort((x, y) => (id(x) < id(y) ? -1 : 1))
  const end = { low, high }
  let state = emptyRelationsState()
  let sequence = 0
  for (const [day, list] of steps) {
    const mails = list.map(([type, from, to]) => mail(++sequence, type, handle(end[from]), handle(end[to])))
    state = ingest(state, evidenceFrom(withInbox(raw, mails)), T0 + day * DAY)
  }
  const bots = raw.bots!.data!.bots.map((b) => b.id)
  const sources: string[] = []
  for (let day = steps.at(-1)![0]; day <= 14; day++) {
    const line = infer(state, bots, T0 + day * DAY).edges.find((e) => e.kind === kind)!
    sources.push(`day ${day}: ${line.from === id(low) ? 'low' : 'high'}`)
  }
  return sources
}

/** `day ${from}: low` to `day 14: low`. */
const lowEvery = (from: number) => Array.from({ length: 15 - from }, (_, i) => `day ${from + i}: low`)

// One handoff each way is a tie, and the line starts from the lower bot id (design 6.2) every day.
// A question one way later decays that way's delegation in two steps instead of one, which can put
// it a rounding error either side of the other way's.

test('a delegation tie starts from the lower bot id every day after a question the higher one asks', () => {
  assert.deepEqual(lineSources([[0, [['handoff', 'low', 'high'], ['handoff', 'high', 'low']]], [1, [['question', 'high', 'low']]]], 'delegates'), lowEvery(1))
})

test('a delegation tie starts from the lower bot id every day after a question the lower one asks', () => {
  assert.deepEqual(lineSources([[0, [['handoff', 'low', 'high'], ['handoff', 'high', 'low']]], [1, [['question', 'low', 'high']]]], 'delegates'), lowEvery(1))
})

test('a delegation tie starts from the lower bot id every day after questions on two days', () => {
  const tie: [number, [string, 'low' | 'high', 'low' | 'high'][]] = [0, [['handoff', 'low', 'high'], ['handoff', 'high', 'low']]]
  assert.deepEqual(lineSources([tie, [1, [['question', 'high', 'low']]], [2, [['question', 'high', 'low']]]], 'delegates'), lowEvery(2))
  assert.deepEqual(lineSources([tie, [1, [['question', 'high', 'low']]], [2, [['question', 'low', 'high']]]], 'delegates'), lowEvery(2))
})

test('a question tie starts from the lower bot id every day after a handoff one way', () => {
  assert.deepEqual(lineSources([[0, [['question', 'low', 'high'], ['question', 'high', 'low']]], [1, [['handoff', 'high', 'low']]]], 'asks'), lowEvery(1))
})

test('questions are secondary lines only, however many', () => {
  assert.deepEqual(inferNumbered([[1, 2, 10, 'asks']]), { edges: ['1->2 asks'], structure: 'mixed' })
  assert.deepEqual(inferNumbered([[1, 2, 3], [1, 2, 2, 'asks']]).edges, ['1->2 asks', '1->2 delegates primary'])
})

test('hub needs one parent whose direct children are at least 60% of the connected bots, the parent included', () => {
  // Parent 1 over 2, 3, 4 of six connected bots (1 to 6): 50%.
  assert.equal(inferNumbered([[1, 2, 3], [1, 3, 3], [1, 4, 3], [5, 6, 3], [6, 5, 3]]).structure, 'mixed')
  // Parent 1 over 2 to 7 of ten connected bots: exactly 60%. 8, 9 and 10 hand work to each other or ask.
  const tenBots = inferNumbered([[1, 2, 3], [1, 3, 3], [1, 4, 3], [1, 5, 3], [1, 6, 3], [1, 7, 3], [8, 9, 3], [9, 8, 3], [10, 8, 1, 'asks']], 10)
  assert.equal(tenBots.edges.filter((e) => e.endsWith(' primary')).length, 6)
  assert.equal(tenBots.structure, 'hub')
  // One bot handing work to the only other one: 1 of 2 connected, 50%; one level, no pair both ways.
  assert.equal(inferNumbered([[1, 2, 3]]).structure, 'mixed')
  // Parent 1 over 2, 3 of five (1 to 5): 40%.
  assert.equal(inferNumbered([[1, 2, 3], [1, 3, 3], [4, 5, 3], [5, 4, 3]]).structure, 'mixed')
  // Two parents, one level each.
  assert.equal(inferNumbered([[1, 2, 3], [3, 4, 3]]).structure, 'mixed')
  assert.equal(inferNumbered([[1, 2, 3], [2, 3, 3]]).structure, 'layered')
  assert.equal(inferNumbered([[1, 2, 3], [2, 1, 3], [3, 4, 3], [4, 3, 3], [5, 6, 3]]).structure, 'mesh')
  assert.equal(inferNumbered([]).structure, 'flat')
})

test('relations with a bot not in the list are left out', () => {
  assert.deepEqual(inferNumbered([[1, 2, 3], [1, 12, 3]], 9).edges, ['1->2 delegates primary'])
})

// --- No cycle, ever (AC-2) ------------------------------------------------------------------------

/** mulberry32: a small seeded generator, so a failing case can be run again. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('over 1000 random evidence sets the main hierarchy is a forest and every left-out pair is a secondary line', () => {
  const rand = random(10)
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1))
  for (let run = 0; run < 1000; run++) {
    const n = int(2, 30)
    const ids = Array.from({ length: n }, (_, i) => botId(i + 1))
    const mails: Evidence['mails'] = []
    const expected = new Set<string>()
    const add = (from: number, to: number, kind: 'delegates' | 'asks') => {
      mails.push({ sequence: mails.length + 1, from: ids[from], to: ids[to], kind, points: int(1, 8) })
      expected.add(`${[ids[from], ids[to]].sort().join('|')} ${kind}`)
    }
    for (let p = int(0, n * 3); p > 0; p--) {
      const from = int(0, n - 1)
      const to = (from + int(1, n - 1)) % n
      const kind = rand() < 0.8 ? 'delegates' : 'asks'
      add(from, to, kind)
      if (rand() < 0.3) add(to, from, kind)
    }
    const { edges } = infer(ingest(emptyRelationsState(), { lastSequence: mails.length, mails, items: [] }, T0), ids, T0)
    const context = `run ${run}`

    const parent = new Map<string, string>()
    for (const e of edges.filter((e) => e.primary)) {
      assert.equal(e.kind, 'delegates', context)
      assert.equal(e.mutual, false, context)
      assert.equal(parent.has(e.to), false, `${context}: two parents`)
      parent.set(e.to, e.from)
    }
    for (const start of ids) {
      const path = new Set<string>()
      for (let at: string | undefined = start; at !== undefined; at = parent.get(at)) {
        assert.equal(path.has(at), false, `${context}: cycle`)
        path.add(at)
      }
    }
    const found = edges.map((e) => `${[e.from, e.to].sort().join('|')} ${e.kind}`)
    assert.equal(new Set(found).size, found.length, `${context}: one edge per pair and kind`)
    assert.deepEqual(new Set(found), expected, context)
  }
})

// --- Same input, same result (AC-3) -----------------------------------------------------------------

function shuffled<T>(list: readonly T[], rand: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const swap = out[i]
    out[i] = out[j]
    out[j] = swap
  }
  return out
}

const shuffledRecord = <T>(record: Record<string, T>, rand: () => number): Record<string, T> =>
  Object.fromEntries(shuffled(Object.entries(record), rand))

/** `raw` with its bot list, mail, items, chats and the per-bot reads all in another order. */
function reorder(raw: RawInput, rand: () => number): RawInput {
  const copy = structuredClone(raw)
  copy.bots!.data!.bots = shuffled(copy.bots!.data!.bots, rand)
  copy.inbox!.data!.messages = shuffled(copy.inbox!.data!.messages, rand)
  for (const read of Object.values(copy.items!)) read!.data!.items = shuffled(read!.data!.items, rand)
  for (const read of Object.values(copy.chats!)) read!.data!.chats = shuffled(read!.data!.chats, rand)
  copy.items = shuffledRecord(copy.items!, rand)
  copy.chats = shuffledRecord(copy.chats!, rand)
  return copy
}

for (const scenario of ['flat', 'hub', 'layered', 'mesh', 'isolated', 'large'] as const) {
  test(`${scenario}: the stored state and the inferred relations are byte for byte the same in any input order`, () => {
    const { raw, baseTime } = loadRaw(scenario)
    // Every item made by the next bot in the list, so item evidence is in play too.
    const bots = raw.bots!.data!.bots.map((b) => b.id)
    bots.forEach((owner, i) => {
      for (const it of raw.items?.[owner]?.data?.items ?? []) it.madeBy = { botId: bots[(i + 1) % bots.length], name: null }
    })
    const run = (input: RawInput) => {
      const state = ingest(emptyRelationsState(), evidenceFrom(input), baseTime)
      const later = ingest(state, evidenceFrom(input), baseTime + 3 * DAY)
      return JSON.stringify({ state, later, inferred: infer(later, input.bots!.data!.bots.map((b) => b.id), baseTime + 4 * DAY) })
    }
    const expected = run(raw)
    const rand = random(scenario.length)
    for (let i = 0; i < 8; i++) assert.equal(run(reorder(raw, rand)), expected, `order ${i}`)
  })
}

test('evidence in any order gives the same state and relations, ties included', () => {
  const rand = random(3)
  const list: [number, number, number][] = [[1, 3, 3], [2, 3, 3], [4, 5, 3], [5, 4, 3], [6, 7, 2], [7, 6, 2], [1, 8, 5], [9, 8, 5]]
  const mails = list.map(([from, to, points], i) => ({ sequence: i + 1, from: botId(from), to: botId(to), kind: 'delegates' as const, points }))
  const ids = Array.from({ length: 9 }, (_, i) => botId(i + 1))
  const run = (m: Evidence['mails'], bots: string[]) => {
    const state = ingest(emptyRelationsState(), { lastSequence: 8, mails: m, items: [] }, T0)
    return JSON.stringify({ state, inferred: infer(state, bots, T0) })
  }
  const expected = run(mails, ids)
  for (let i = 0; i < 20; i++) assert.equal(run(shuffled(mails, rand), shuffled(ids, rand)), expected)
})

// --- What mail counts (AC-6) ---------------------------------------------------------------------

test('only mail between two different bots resolved from their chats counts, and only handoff, status and question', () => {
  const { raw, id, handle } = hubReads()
  const shared = '00000000-0000-4000-8000-00000000cc01'
  for (const name of ['bot-c', 'bot-d']) {
    raw.chats![id(name)]!.data!.chats.push({
      id: shared, home: false, closed: false, self: false, title: null, lastActivityAt: null, lastAsked: null, lastSaid: null,
    })
  }
  const unknownChat = 'orca_session_id:00000000-0000-4000-8000-00000000cc02'
  const reads = withInbox(raw, [
    mail(1, 'handoff', 'run:00000000-0000-4000-8000-00000000dd01', handle('bot-a')),
    mail(2, 'handoff', 'run_0001', handle('bot-a')),
    mail(3, 'handoff', 'structworker:worker-1', handle('bot-a')),
    mail(4, 'handoff', handle('hub'), 'structworker:worker-1'),
    mail(5, 'handoff', unknownChat, handle('bot-a')),
    mail(6, 'handoff', `orca_session_id:${shared}`, handle('bot-b')),
    mail(7, 'handoff', handle('bot-a'), handle('bot-a')),
    mail(8, 'worker_done', handle('bot-a'), handle('hub')),
    mail(9, 'escalation', handle('hub'), handle('bot-a')),
    mail(10, 'handoff', 'bot-a', handle('bot-b')),
    mail(11, 'handoff', unknownChat, handle('bot-a'), JSON.stringify({ bot: 'hub', requester: 'hub', from: 'hub', botName: 'hub' })),
    mail(12, 'handoff', handle('hub'), handle('bot-e')),
    mail(13, 'status', handle('bot-e'), handle('hub')),
    mail(14, 'question', handle('bot-e'), handle('bot-d')),
  ])
  const evidence = evidenceFrom(reads)
  assert.deepEqual(evidence.mails, [
    { sequence: 12, from: id('hub'), to: id('bot-e'), kind: 'delegates', points: 3 },
    { sequence: 13, from: id('hub'), to: id('bot-e'), kind: 'delegates', points: 1 },
    { sequence: 14, from: id('bot-e'), to: id('bot-d'), kind: 'asks', points: 1 },
  ])
  assert.equal(evidence.lastSequence, 14)
})

test('an item counts only when another listed bot made it', () => {
  const { raw, id } = hubReads()
  const evidence = evidenceFrom(withItems(raw, [
    { owner: id('bot-a'), item: item('00000000-0000-4000-8000-00000000aa11', 51, '00000000-0000-4000-8000-0000000fffff') },
    { owner: id('bot-a'), item: item('00000000-0000-4000-8000-00000000aa12', 52, 'hub') },
    { owner: id('bot-a'), item: item('00000000-0000-4000-8000-00000000aa13', 53, id('bot-a')) },
    { owner: id('bot-a'), item: item('00000000-0000-4000-8000-00000000aa14', 54, id('bot-b')) },
  ]))
  assert.deepEqual(evidence.items.map(({ key: _key, ...p }) => p), [{ from: id('bot-b'), to: id('bot-a'), kind: 'delegates', points: 3 }])
  assert.match(evidence.items[0].key, /^[0-9a-f]{16}$/)
  assert.equal(evidence.items[0].key.includes('aa14'), false)
})
