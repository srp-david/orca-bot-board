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
