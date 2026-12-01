// AC-3, AC-5 (#7): each panel request checks its input, does its one thing and answers with plain
// JSON (docs/design.md 9). A rejected request is `invalid_params` and changes nothing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import {
  handlePresenceReport,
  handleRefreshNow,
  handleSnapshotGet,
  MAX_INPUT_BYTES,
  toJson,
} from '../src/requests.ts'
import type { RefreshOutcome } from '../src/schedule/scheduler.ts'
import { loadRaw } from './snapshot-fixtures.ts'

const isInvalidParams = (err: unknown) => (err as { code?: string }).code === 'invalid_params'

const hub = (): Snapshot => {
  const { raw, baseTime } = loadRaw('hub')
  return build(raw, null, baseTime, null)
}

/** Every input a request takes no part of: wrong type, extra or reserved keys, too long. */
const reserved = ['{"__proto__":{"x":1}}', '{"constructor":1}', '{"prototype":1}'].map((t) => JSON.parse(t) as unknown)
const huge = 'a'.repeat(MAX_INPUT_BYTES + 1)

test('presence.report takes { panelId } of 1 to 64 letters, digits, _ or -, and answers the tier', () => {
  const reported: string[] = []
  const deps = { report: (id: string) => reported.push(id), tier: () => 'visible' as const }
  assert.deepEqual(handlePresenceReport({ panelId: 'p-1_A' }, deps), { tier: 'visible' })
  assert.deepEqual(handlePresenceReport({ panelId: 'x'.repeat(64) }, deps), { tier: 'visible' })
  assert.deepEqual(reported, ['p-1_A', 'x'.repeat(64)])

  const rejected: unknown[] = [
    undefined, null, 'p1', 7, [], {}, { panelId: '' }, { panelId: 'x'.repeat(65) }, { panelId: 'a b' },
    { panelId: 'a/b' }, { panelId: 'é' }, { panelId: 12 }, { panelId: null }, { panelId: 'p1', extra: 1 },
    { panelId: 'p1', hold: true }, { panelId: huge }, ...reserved,
    ...reserved.map((r) => ({ ...(r as object), panelId: 'p1' })),
    JSON.parse('{"panelId":"p1","__proto__":{"x":1}}'),
  ]
  for (const input of rejected) {
    assert.throws(() => handlePresenceReport(input, deps), isInvalidParams, JSON.stringify(input))
  }
  assert.equal(reported.length, 2, 'a rejected report reaches nobody')
})

test('snapshot.get answers the snapshot, or unchanged when haveRev is the current rev', () => {
  const snap = hub()
  const deps = { current: () => snap }
  assert.deepEqual(handleSnapshotGet(undefined, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({}, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({ haveRev: snap.rev + 1 }, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({ haveRev: 0 }, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({ haveRev: snap.rev }, deps), { rev: snap.rev, unchanged: true })
})

test('snapshot.get takes only { haveRev?: whole number >= 0 }', () => {
  const deps = { current: hub }
  const rejected: unknown[] = [
    null, 1, 'x', [], { haveRev: -1 }, { haveRev: 1.5 }, { haveRev: '1' }, { haveRev: null },
    { haveRev: Number.NaN }, { haveRev: Infinity }, { haveRev: 2 ** 60 }, { haveRev: 1, extra: 1 },
    { rev: 1 }, { haveRev: 1, pad: huge }, ...reserved,
  ]
  for (const input of rejected) {
    assert.throws(() => handleSnapshotGet(input, deps), isInvalidParams, JSON.stringify(input))
  }
})

test('refresh.now takes nothing or {}, and answers the outcome without undefined', () => {
  const outcomes: RefreshOutcome[] = [{ started: true }, { started: false, retryAfterMs: 1200 }, { started: false }]
  let next = 0
  let asked = 0
  const deps = {
    refreshNow: () => {
      asked++
      return outcomes[next++]!
    },
  }
  assert.deepEqual(handleRefreshNow(undefined, deps), { started: true })
  assert.deepEqual(handleRefreshNow({}, deps), { started: false, retryAfterMs: 1200 })
  assert.deepEqual(handleRefreshNow(undefined, deps), { started: false })
  for (const input of [null, 1, 'x', [], { force: true }, { pad: huge }, ...reserved]) {
    assert.throws(() => handleRefreshNow(input, deps), isInvalidParams, JSON.stringify(input))
  }
  assert.equal(asked, 3, 'a rejected refresh starts nothing')
})

test('an outcome with undefined fields loses them on the way out', () => {
  const answer = handleRefreshNow(undefined, { refreshNow: () => ({ started: false, retryAfterMs: undefined }) })
  assert.deepEqual(Object.keys(answer), ['started'])
  assert.deepEqual(toJson({ a: undefined, b: [undefined, 1], c: { d: undefined } }), { b: [null, 1], c: {} })
})
