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
