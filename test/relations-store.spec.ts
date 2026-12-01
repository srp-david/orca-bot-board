// The `relations.v1` store (docs/design.md 5.2, 5.4): what it writes, when, and what it does with a
// stored value it cannot use. Driven through createRelationsStore with a fake clock and storage.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInboxMessage } from '../src/model/guards.ts'
import { createRelationsStore, RELATIONS_STORAGE_KEY } from '../src/model/relations-store.ts'
import type { RawInput } from '../src/model/snapshot.ts'
import { loadRaw } from './snapshot-fixtures.ts'

const T0 = 1_790_845_200_000
const SECOND = 1000
const UUID = /^00000000-0000-4000-8000-[0-9a-f]{12}$/

function fakeStorage(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  const writes: { key: string; value: unknown }[] = []
  return {
    data,
    writes,
    storage: {
      async get(key: string) {
        return data.has(key) ? structuredClone(data.get(key)) : null
      },
      async set(key: string, value: unknown) {
        writes.push({ key, value: structuredClone(value) })
        data.set(key, structuredClone(value))
      },
    },
  }
}

function fakeClock(start = T0) {
  const clock = { at: start, now: () => clock.at }
  return clock
}

/** The demo `hub` reads, with only the first `count` of its mail in the inbox. */
function hubReads(count?: number): RawInput {
  const { raw } = loadRaw('hub')
  const messages = raw.inbox!.data!.messages
  const kept: RawInboxMessage[] = count === undefined ? messages : [...messages].sort((a, b) => a.sequence - b.sequence).slice(0, count)
  return { ...raw, inbox: { ...raw.inbox!, data: { count: kept.length, messages: kept } } }
}

const relationsWrites = (writes: { key: string }[]) => writes.filter((w) => w.key === RELATIONS_STORAGE_KEY).length

test('with nothing stored, the store starts empty and writes the first change at once', async () => {
  const { storage, writes, data } = fakeStorage()
  const store = createRelationsStore({ storage, clock: fakeClock() })
  await store.load()
  assert.equal(store.current().restored, 'empty')
  assert.equal(store.current().relations, null)
  await store.update(hubReads(), T0)
  assert.equal(relationsWrites(writes), 1)
  assert.equal(store.current().relations?.structure, 'hub')
  assert.deepEqual(data.get(RELATIONS_STORAGE_KEY), store.current().state)
})

test('changes are written at most once in 60 seconds; one held back goes with a later update', async () => {
  const { storage, writes } = fakeStorage()
  const clock = fakeClock()
  const store = createRelationsStore({ storage, clock })
  await store.load()
  await store.update(hubReads(2), T0)
  assert.equal(relationsWrites(writes), 1)

  clock.at = T0 + 30 * SECOND
  await store.update(hubReads(4), clock.at) // new mail, but too soon
  assert.equal(relationsWrites(writes), 1)

  clock.at = T0 + 59 * SECOND
  await store.update(hubReads(4), clock.at) // nothing new, still too soon
  assert.equal(relationsWrites(writes), 1)

  clock.at = T0 + 60 * SECOND
  await store.update(hubReads(4), clock.at) // nothing new, but the held-back change goes now
  assert.equal(relationsWrites(writes), 2)
  assert.equal((writes[1].value as { lastSequence: number }).lastSequence, 4)

  clock.at = T0 + 600 * SECOND
  await store.update(hubReads(4), clock.at) // nothing changed: nothing written
  assert.equal(relationsWrites(writes), 2)
})

test('flush writes a held-back change at once, and nothing when nothing changed', async () => {
  const { storage, writes } = fakeStorage()
  const clock = fakeClock()
  const store = createRelationsStore({ storage, clock })
  await store.update(hubReads(2), T0)
  clock.at = T0 + 5 * SECOND
  await store.update(hubReads(6), clock.at)
  assert.equal(relationsWrites(writes), 1)
  await store.flush()
  assert.equal(relationsWrites(writes), 2)
  await store.flush()
  assert.equal(relationsWrites(writes), 2)
})

test('a stored state is loaded back, and the same reads again change nothing', async () => {
  const first = fakeStorage()
  const before = createRelationsStore({ storage: first.storage, clock: fakeClock() })
  await before.update(hubReads(), T0)
  const stored = first.data.get(RELATIONS_STORAGE_KEY)

  const { storage, writes } = fakeStorage({ [RELATIONS_STORAGE_KEY]: stored })
  const clock = fakeClock(T0 + 120 * SECOND)
  const after = createRelationsStore({ storage, clock })
  await after.load()
  assert.equal(after.current().restored, 'loaded')
  assert.deepEqual(after.current().state, stored)
  await after.update(hubReads(), clock.at)
  await after.flush()
  assert.equal(relationsWrites(writes), 0)
  assert.equal(after.current().relations?.structure, 'hub')
})

const BOT_A = '00000000-0000-4000-8000-000000000001'
const BOT_B = '00000000-0000-4000-8000-000000000002'
const goodPair = { delegates: 3, asks: 0, lastAt: T0 }
const good = { schema: 1, lastSequence: 4, pairs: { [`${BOT_A}|${BOT_B}`]: goodPair }, seenItems: ['0123456789abcdef'] }

const unusable: [string, unknown][] = [
  ['a newer schema', { ...good, schema: 2 }],
  ['an older schema', { ...good, schema: 0 }],
  ['text', 'relations'],
  ['a list', [good]],
  ['no pairs', { schema: 1, lastSequence: 4, seenItems: [] }],
  ['no seenItems', { schema: 1, lastSequence: 4, pairs: {} }],
  ['a fractional lastSequence', { ...good, lastSequence: 1.5 }],
  ['a pair key that is not two bot ids', { ...good, pairs: { 'bot-a|bot-b': goodPair } }],
  ['a pair of one bot with itself', { ...good, pairs: { [`${BOT_A}|${BOT_A}`]: goodPair } }],
  ['a negative score', { ...good, pairs: { [`${BOT_A}|${BOT_B}`]: { ...goodPair, asks: -1 } } }],
  ['a score that is not a number', { ...good, pairs: { [`${BOT_A}|${BOT_B}`]: { ...goodPair, delegates: '3' } } }],
  ['a pair without lastAt', { ...good, pairs: { [`${BOT_A}|${BOT_B}`]: { delegates: 3, asks: 0 } } }],
  ['a seen item that is not a hash', { ...good, seenItems: ['00000000-0000-4000-8000-00000000aa01'] }],
  ['a seen item that is not text', { ...good, seenItems: [{ key: '0123456789abcdef' }] }],
]

// Keys the store never writes mean the value is not ours, or carries text relations.v1 must not
// hold: none of it is trusted, the mail cursor included.
const foreign: [string, unknown][] = [
  ['a key the store does not write at the top level', { ...good, lastSequence: 50, body: 'synthetic' }],
  ['a key the store does not write in a pair', { ...good, lastSequence: 50, pairs: { [`${BOT_A}|${BOT_B}`]: { ...goodPair, payload: 'synthetic' } } }],
]

for (const [what, value] of foreign) {
  test(`a stored value with ${what} is reset: its cursor is not used, and the first change is saved over it`, async () => {
    const { storage, writes, data } = fakeStorage({ [RELATIONS_STORAGE_KEY]: value })
    const clock = fakeClock()
    const store = createRelationsStore({ storage, clock })
    await store.load()
    assert.equal(store.current().restored, 'reset')
    assert.deepEqual(store.current().state, { schema: 1, lastSequence: -1, pairs: {}, seenItems: [] })

    await store.update({}, T0)
    await store.flush()
    assert.equal(relationsWrites(writes), 0)
    assert.deepEqual(data.get(RELATIONS_STORAGE_KEY), value)

    // The hub demo's mail is numbered at or below the stored cursor of 50, and is counted all the same.
    const reads = hubReads()
    assert.ok(reads.inbox!.data!.messages.every((m) => m.sequence <= 50))
    clock.at = T0 + SECOND
    await store.update(reads, clock.at)
    assert.equal(store.current().relations?.structure, 'hub')
    assert.ok(Object.keys(store.current().state.pairs).length > 0)
    assert.equal(relationsWrites(writes), 1)
    assert.deepEqual(data.get(RELATIONS_STORAGE_KEY), store.current().state)
  })
}

for (const [what, value] of unusable) {
  test(`a stored value with ${what} is not used: the store starts empty and keeps the value until it has a change to save`, async () => {
    const { storage, writes, data } = fakeStorage({ [RELATIONS_STORAGE_KEY]: value })
    const clock = fakeClock()
    const store = createRelationsStore({ storage, clock })
    await store.load()
    assert.equal(store.current().restored, 'reset')
    assert.deepEqual(store.current().state, { schema: 1, lastSequence: -1, pairs: {}, seenItems: [] })

    await store.update({}, T0) // no reads: no change
    await store.flush()
    assert.equal(relationsWrites(writes), 0)
    assert.deepEqual(data.get(RELATIONS_STORAGE_KEY), value)

    clock.at = T0 + SECOND
    await store.update(hubReads(), clock.at) // a change: written over the old value
    assert.equal(relationsWrites(writes), 1)
    assert.deepEqual(data.get(RELATIONS_STORAGE_KEY), store.current().state)
  })
}

test('relations.v1 holds bot ids, numbers and fixed key names only, never mail or item text', async () => {
  const { raw } = loadRaw('large')
  const bots = raw.bots!.data!.bots.map((b) => b.id)
  bots.forEach((owner, i) => {
    for (const it of raw.items?.[owner]?.data?.items ?? []) it.madeBy = { botId: bots[(i + 1) % bots.length], name: null }
  })
  const { storage, data } = fakeStorage()
  const store = createRelationsStore({ storage, clock: fakeClock() })
  await store.update(raw, T0)
  await store.flush()
  const stored = data.get(RELATIONS_STORAGE_KEY) as Record<string, unknown>

  assert.deepEqual(Object.keys(stored).sort(), ['lastSequence', 'pairs', 'schema', 'seenItems'])
  assert.equal(stored.schema, 1)
  assert.equal(typeof stored.lastSequence, 'number')
  const pairs = Object.entries(stored.pairs as Record<string, Record<string, unknown>>)
  assert.ok(pairs.length > 0)
  for (const [key, value] of pairs) {
    const [from, to, ...rest] = key.split('|')
    assert.match(from, UUID)
    assert.match(to, UUID)
    assert.deepEqual(rest, [])
    assert.deepEqual(Object.keys(value).sort(), ['asks', 'delegates', 'lastAt'])
    for (const v of Object.values(value)) assert.equal(typeof v, 'number')
  }
  const seen = stored.seenItems as unknown[]
  assert.ok(seen.length > 0)
  for (const hash of seen) assert.match(String(hash), /^[0-9a-f]{16}$/)

  // None of the reads' text, ids or numbers that are not bot ids got in.
  const text = JSON.stringify(stored)
  const messages = raw.inbox!.data!.messages
  const items = bots.flatMap((b) => raw.items?.[b]?.data?.items ?? [])
  const chats = bots.flatMap((b) => raw.chats?.[b]?.data?.chats ?? [])
  const forbidden = [
    ...messages.flatMap((m) => [m.id, m.subject, m.body, m.from_handle, m.to_handle, m.run_id ?? '']),
    ...items.flatMap((i) => [i.uid, i.title]),
    ...chats.map((c) => c.id),
    ...raw.bots!.data!.bots.map((b) => `"${b.name}"`),
  ].filter((s) => s !== '')
  for (const s of forbidden) assert.equal(text.includes(s), false, 'a read value is in relations.v1')
})

test('after dispose, updates and flushes write nothing', async () => {
  const { storage, writes } = fakeStorage()
  const store = createRelationsStore({ storage, clock: fakeClock() })
  await store.load()
  store.dispose()
  await store.update(hubReads(), T0)
  await store.flush()
  assert.equal(relationsWrites(writes), 0)
})
