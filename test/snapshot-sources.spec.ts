// AC-3: with some reads missing, the Snapshot is built from the rest and `sources` says what is
// missing. Per-bot reads report how many bots were read in `coverage`.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInput } from '../src/model/snapshot.ts'
import { build } from '../src/model/snapshot.ts'
import type { Snapshot, SourceKind } from '../src/protocol.ts'
import { loadRaw } from './snapshot-fixtures.ts'

const KINDS: SourceKind[] = ['bots', 'items', 'itemDetails', 'work', 'chats', 'worktrees', 'automations', 'inbox', 'workers']

const statusOf = (snap: Snapshot, source: SourceKind) => snap.sources.find((s) => s.source === source)!

/** What is left of the hub demo (6 bots, 7 open items, 9 mails, 3 agents, 4 workers, 3 automations) when one read is missing. */
type Rest = { bots: number; items: number; flows: number; flowsFromBot: number; agents: number; workers: number; automations: number; homeBots: number }

const FULL: Rest = { bots: 6, items: 7, flows: 9, flowsFromBot: 8, agents: 3, workers: 4, automations: 3, homeBots: 6 }

const WITHOUT: Record<SourceKind, Rest> = {
  bots: { ...FULL, bots: 0, homeBots: 0 },
  items: { ...FULL, items: 0 },
  itemDetails: FULL,
  work: { ...FULL, workers: 3 }, // the bot-started dispatch is known only from `bot work list`
  chats: { ...FULL, flowsFromBot: 0 }, // mail addresses resolve through bot chats
  worktrees: { ...FULL, agents: 0, homeBots: 0 },
  automations: { ...FULL, automations: 0 },
  inbox: { ...FULL, flows: 0, flowsFromBot: 0 },
  workers: { ...FULL, workers: 1 },
}

function restOf(snap: Snapshot): Rest {
  return {
    bots: snap.bots.length,
    items: snap.items.length,
    flows: snap.flows.length,
    flowsFromBot: snap.flows.filter((f) => f.from.kind === 'bot').length,
    agents: snap.agents.filter((a) => a.kind === 'agent').length,
    workers: snap.agents.filter((a) => a.kind === 'worker').length,
    automations: snap.automations.length,
    homeBots: snap.bots.filter((b) => b.home).length,
  }
}

test('the full hub demo reads every source', () => {
  const { raw, baseTime } = loadRaw('hub')
  const snap = build(raw, null, baseTime, null)
  assert.deepEqual(restOf(snap), FULL)
  for (const kind of KINDS) assert.equal(statusOf(snap, kind).ok, true, kind)
})

for (const missing of KINDS) {
  for (const absent of ['null', 'no key'] as const) {
    test(`without ${missing} (${absent}) the rest is built and ${missing} is marked not ok`, () => {
      const { raw, baseTime } = loadRaw('hub')
      if (absent === 'null') raw[missing] = null
      else delete raw[missing]
      const snap = build(raw, null, baseTime, null)
      assert.deepEqual(restOf(snap), WITHOUT[missing])
      const status = statusOf(snap, missing)
      assert.equal(status.ok, false)
      assert.equal(status.lastOkAt, null)
      assert.equal(status.error, null, 'never read is not an error')
      for (const other of KINDS.filter((k) => k !== missing)) assert.equal(statusOf(snap, other).ok, true, `${other} stays ok`)
    })
  }
}

test('with every source null the snapshot is empty and every source is not ok', () => {
  const raw = Object.fromEntries(KINDS.map((k) => [k, null])) as RawInput
  const snap = build(raw, null, 5, null)
  assert.deepEqual(restOf(snap), { bots: 0, items: 0, flows: 0, flowsFromBot: 0, agents: 0, workers: 0, automations: 0, homeBots: 0 })
  assert.deepEqual(snap.score, { working: 0, byProvider: {}, needsYou: 0, blocked: 0, failed: 0 })
  assert.deepEqual(snap.sources.map((s) => s.source), KINDS)
  for (const status of snap.sources) {
    assert.equal(status.ok, false, status.source)
    assert.equal(status.lastOkAt, null, status.source)
  }
  assert.deepEqual(build({}, null, 5, null).sources, snap.sources, 'an empty object means the same')
})

test('per-bot reads missing for some bots show in coverage, and the other bots still count', () => {
  const { raw, baseTime } = loadRaw('hub')
  const [hub, botA, , , , botE] = raw.bots!.data!.bots.map((b) => b.id)
  delete raw.items![botA] // bot-a: one needs-you item
  raw.items![botE] = null // bot-e: the waiting item
  delete raw.chats![hub]
  const snap = build(raw, null, baseTime, null)

  assert.deepEqual(statusOf(snap, 'items').coverage, { done: 4, total: 6 })
  assert.equal(statusOf(snap, 'items').ok, false)
  assert.deepEqual(statusOf(snap, 'chats').coverage, { done: 5, total: 6 })
  assert.equal(statusOf(snap, 'chats').ok, false)
  assert.deepEqual(statusOf(snap, 'work').coverage, { done: 6, total: 6 })
  assert.equal(statusOf(snap, 'work').ok, true)

  assert.equal(snap.items.length, 5)
  assert.equal(snap.items.filter((i) => i.status === 'needs_you').length, 3)
  assert.deepEqual(statusOf(snap, 'itemDetails').coverage, { done: 3, total: 3 }, 'details are counted against the needs-you items shown')
  // Mail to or from hub no longer resolves: hub's chats are not read.
  assert.equal(snap.flows.filter((f) => f.from.kind === 'bot').length, 3)
})

test('a failing read that still has its last good data is used, marked not ok, with its error', () => {
  const { raw, baseTime } = loadRaw('hub')
  const botA = raw.bots!.data!.bots[1].id
  raw.items![botA]!.error = { code: 'timeout', message: 'read timed out' }
  raw.inbox!.error = { code: 'runtime_unavailable', message: 'no runtime' }
  raw.inbox!.lastOkAt = baseTime - 180_000
  const snap = build(raw, null, baseTime, null)

  assert.equal(snap.items.length, 7, 'last good items are still shown')
  assert.equal(snap.flows.length, 9, 'last good mail is still shown')
  assert.deepEqual(statusOf(snap, 'inbox'), {
    source: 'inbox',
    ok: false,
    lastOkAt: baseTime - 180_000,
    error: { code: 'runtime_unavailable', message: 'no runtime' },
  })
  const items = statusOf(snap, 'items')
  assert.equal(items.ok, false)
  assert.deepEqual(items.error, { code: 'timeout', message: 'read timed out' })
  assert.deepEqual(items.coverage, { done: 6, total: 6 })
})

test('a failing read with no data keeps when it last worked', () => {
  const { raw, baseTime } = loadRaw('hub')
  raw.automations = { data: null, lastOkAt: baseTime - 600_000, error: { code: 'invalid_output', message: 'not JSON' } }
  const snap = build(raw, null, baseTime, null)
  assert.equal(snap.automations.length, 0)
  assert.deepEqual(statusOf(snap, 'automations'), {
    source: 'automations',
    ok: false,
    lastOkAt: baseTime - 600_000,
    error: { code: 'invalid_output', message: 'not JSON' },
  })
})
