// The quiet header line (docs/design.md 3, 11): nothing unless something has been wrong for long.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { headerNotice, initialState, reduce, type PanelEvent, type PanelState } from '../src/panel/store.ts'
import type { Snapshot, SourceKind, SourceStatus } from '../src/protocol.ts'
import { START, SECOND, MINUTE } from './schedule-fakes.ts'

const KINDS: SourceKind[] = ['bots', 'items', 'itemDetails', 'work', 'chats', 'worktrees', 'automations', 'inbox', 'workers']

const ok = (source: SourceKind, lastOkAt = START): SourceStatus => ({ source, ok: true, lastOkAt, error: null })
const failing = (source: SourceKind, lastOkAt: number | null, code = 'timeout'): SourceStatus => ({
  source, ok: false, lastOkAt, error: { code, message: 'failed' },
})

function snapshotWith(...replaced: SourceStatus[]): Snapshot {
  return {
    rev: 1,
    builtAt: START,
    sources: KINDS.map((k) => replaced.find((s) => s.source === k) ?? ok(k)),
    bots: [], items: [], agents: [], automations: [], flows: [],
    graph: { edges: [], structure: 'flat' },
    signals: [],
    score: { working: 0, byProvider: {}, needsYou: 0, blocked: 0, failed: 0 },
    truncated: { items: false, flows: false, agents: false, automations: false, questions: false },
  }
}

const received = (snapshot: Snapshot, at = START): PanelEvent => ({ type: 'snapshot.received', snapshot, at })
const run = (...events: PanelEvent[]): PanelState => events.reduce(reduce, initialState())
const connected = (...sources: SourceStatus[]) => run(received(snapshotWith(...sources)), { type: 'connected' })

test('quiet before the first answer, and while every source is fine', () => {
  assert.equal(headerNotice(initialState(), START), null)
  assert.equal(headerNotice(connected(), START + 60 * MINUTE), null)
})

test('a source not read yet is not a failure', () => {
  const unread: SourceStatus = { source: 'inbox', ok: false, lastOkAt: null, error: null }
  assert.equal(headerNotice(connected(unread), START + 60 * MINUTE), null)
})

test('a failing source is quiet up to twice the expected period, 40 s by default, and named after that', () => {
  const state = connected(failing('inbox', START))
  assert.equal(headerNotice(state, START + 40 * SECOND), null)
  assert.deepEqual(headerNotice(state, START + 40 * SECOND + 1), { kind: 'source', source: 'inbox', forMs: 40 * SECOND + 1 })
})

test('the expected period follows visibleSeconds', () => {
  const state = reduce(connected(failing('inbox', START)), {
    type: 'settings.changed', settings: { language: 'ko', animations: 'system', visibleSeconds: 60 },
  })
  assert.equal(headerNotice(state, START + 120 * SECOND), null)
  assert.notEqual(headerNotice(state, START + 121 * SECOND), null)
})

test('a source that never worked counts from when the panel first saw it fail, however often it is seen again', () => {
  const state = run(
    { type: 'connected' },
    received(snapshotWith(failing('bots', null)), START),
    received(snapshotWith(failing('bots', null)), START + 30 * SECOND),
  )
  assert.equal(headerNotice(state, START + 40 * SECOND), null)
  assert.deepEqual(headerNotice(state, START + 3 * MINUTE), { kind: 'source', source: 'bots', forMs: 3 * MINUTE })
})

test('a recovered source is forgotten: failing again starts a new count', () => {
  const state = run(
    { type: 'connected' },
    received(snapshotWith(failing('bots', null)), START),
    received(snapshotWith(ok('bots')), START + MINUTE),
    received(snapshotWith(failing('bots', null)), START + 2 * MINUTE),
  )
  assert.equal(headerNotice(state, START + 2 * MINUTE + 40 * SECOND), null)
  assert.notEqual(headerNotice(state, START + 2 * MINUTE + 41 * SECOND), null)
})

test('of several failing sources the first one past the limit, in the order of sources, is named', () => {
  const now = START + 10 * MINUTE
  const state = connected(failing('items', now - SECOND), failing('inbox', START), failing('work', START + MINUTE))
  assert.deepEqual(headerNotice(state, now), { kind: 'source', source: 'work', forMs: 9 * MINUTE })
})

test('a missing CLI and an unreachable Orca are named at once', () => {
  assert.deepEqual(headerNotice(connected(failing('inbox', START, 'not_found')), START), { kind: 'cliNotFound' })
  assert.deepEqual(headerNotice(connected(failing('inbox', START, 'runtime_unavailable')), START), { kind: 'runtimeUnavailable' })
})

test('an error code left on a source that is fine again is not shown', () => {
  const fine: SourceStatus = { source: 'bots', ok: true, lastOkAt: START, error: { code: 'not_found', message: '' } }
  assert.equal(headerNotice(connected(fine), START + MINUTE), null)
})

test('only the most important line is shown: waiting, CLI, Orca, saving, then a source', () => {
  const now = START + 10 * MINUTE
  let state = connected(
    failing('bots', START), failing('items', START, 'runtime_unavailable'), failing('inbox', START, 'not_found'),
  )
  state = reduce(state, { type: 'save.changed', failed: true })
  state = reduce(state, { type: 'lost' })
  assert.deepEqual(headerNotice(state, now), { kind: 'waiting' })
  state = reduce(state, { type: 'connected' })
  assert.deepEqual(headerNotice(state, now), { kind: 'cliNotFound' })
  state = reduce(state, received(snapshotWith(failing('bots', START), failing('items', START, 'runtime_unavailable')), now))
  assert.deepEqual(headerNotice(state, now), { kind: 'runtimeUnavailable' })
  state = reduce(state, received(snapshotWith(failing('bots', START)), now))
  assert.deepEqual(headerNotice(state, now), { kind: 'saveFailed' })
  state = reduce(state, { type: 'save.changed', failed: false })
  assert.deepEqual(headerNotice(state, now), { kind: 'source', source: 'bots', forMs: 10 * MINUTE })
})

test('waiting is shown even before any snapshot', () => {
  assert.deepEqual(headerNotice(run({ type: 'lost' }), START), { kind: 'waiting' })
})
