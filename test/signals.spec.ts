// The six signals' limits, on both sides (docs/design.md 6.5).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectSignals, hasFailureAttention, type SignalInput } from '../src/model/signals.ts'
import type { Agent, Automation, Item, Signal } from '../src/protocol.ts'

const NOW = 1_790_000_000_000
const MINUTE = 60_000

const item = (change: Partial<Item>): Item => ({
  uid: 'item-1', number: 1, botId: 'bot-1', title: 'an item', status: 'needs_you', chat: { id: '', kind: 'chat', title: '' }, madeByBotId: null,
  question: null, wait: null, links: [], lastActivityAt: NOW, createdAt: NOW, related: [], ...change,
})

const detect = (input: Partial<SignalInput>): Signal[] =>
  detectSignals({ items: [], agents: [], automations: [], now: NOW, staleNeedsYouMinutes: 30, ...input })

test('stale-needs-you: a decision waits exactly as long as the setting says, then one millisecond more', () => {
  const at = (age: number, staleNeedsYouMinutes = 30) => detect({ items: [item({ lastActivityAt: NOW - age })], staleNeedsYouMinutes })
  assert.deepEqual(at(1_800_000), [])
  assert.deepEqual(at(1_800_001), [
    { kind: 'stale-needs-you', botId: 'bot-1', itemUid: 'item-1', since: NOW - 1_800_001, thresholdMinutes: 30 },
  ])
  assert.deepEqual(at(900_000, 15), [])
  assert.deepEqual(at(900_001, 15).map((s) => [s.kind, s.thresholdMinutes]), [['stale-needs-you', 15]])
})

test('stale-needs-you: only an item that needs an answer', () => {
  for (const status of ['in_progress', 'waiting', 'planned'] as const) {
    assert.deepEqual(detect({ items: [item({ status, lastActivityAt: NOW - 31 * MINUTE })] }), [], status)
  }
})

const agent = (change: Partial<Agent>): Agent => ({
  key: 'ag-1', botId: 'bot-1', kind: 'agent', provider: 'claude', state: 'working', title: '', workspace: '', since: NOW - MINUTE, canFocus: false, ...change,
})
const inProgress = (change: Partial<Item> = {}) => item({ status: 'in_progress', lastActivityAt: NOW - 3_600_001, ...change })

test('orphan-in-progress: no one works on it for exactly 60 minutes, then one millisecond more', () => {
  assert.deepEqual(detect({ items: [inProgress({ lastActivityAt: NOW - 3_600_000 })] }), [])
  assert.deepEqual(detect({ items: [inProgress()] }), [
    { kind: 'orphan-in-progress', botId: 'bot-1', itemUid: 'item-1', since: NOW - 3_600_001 },
  ])
})

test('orphan-in-progress: a working worker of a linked dispatch takes it back, one that ended does not', () => {
  const links: Item['links'] = [{ kind: 'pr', ref: 'other' }, { kind: 'dispatch', ref: 'ended' }, { kind: 'dispatch', ref: 'live' }]
  const worker = (dispatchId: string, state: Agent['state']) => agent({ key: `wk:${dispatchId}`, botId: 'bot-2', kind: 'worker', state })
  const kinds = (agents: Agent[]) => detect({ items: [inProgress({ links })], agents, workerKey: (id) => `wk:${id}` }).map((s) => s.kind)
  assert.deepEqual(kinds([worker('ended', 'done'), worker('live', 'working')]), [])
  assert.deepEqual(kinds([worker('ended', 'done'), worker('live', 'unknown')]), ['orphan-in-progress'])
  assert.deepEqual(kinds([worker('other', 'working')]), ['orphan-in-progress'], 'a pull request is not a dispatch')
})

test('orphan-in-progress: a working agent or worker of the same bot takes it back, one of another bot or none does not', () => {
  const kinds = (change: Partial<Agent>) => detect({ items: [inProgress()], agents: [agent(change)] }).map((s) => s.kind)
  assert.deepEqual(kinds({}), [])
  assert.deepEqual(kinds({ kind: 'worker' }), [])
  assert.deepEqual(kinds({ state: 'waiting' }), ['orphan-in-progress'])
  assert.deepEqual(kinds({ botId: 'bot-2' }), ['orphan-in-progress'])
  assert.deepEqual(kinds({ botId: null }), ['orphan-in-progress'])
})

const automation = (change: Partial<Automation>): Automation => ({
  id: 'auto-1', name: 'nightly', botId: 'bot-1', enabled: true, nextRunAt: null, lastRunAt: NOW - MINUTE, lastRun: 'failed', ...change,
})

test('failed-automation: only a last run told as failed; an unknown one is not', () => {
  assert.deepEqual(detect({ automations: [automation({})] }), [
    { kind: 'failed-automation', botId: 'bot-1', automationId: 'auto-1', since: NOW - MINUTE },
  ])
  for (const lastRun of ['ok', 'skipped', 'unknown'] as const) assert.deepEqual(detect({ automations: [automation({ lastRun })] }), [], lastRun)
})

test('failed-automation: one of no bot, with no time of its run, is of now', () => {
  assert.deepEqual(detect({ automations: [automation({ botId: null, lastRunAt: null })] }), [
    { kind: 'failed-automation', botId: null, automationId: 'auto-1', since: NOW },
  ])
})

const worker = (change: Partial<Agent> = {}) => agent({ key: 'wk-1', kind: 'worker', state: 'failed', since: NOW - MINUTE, ...change })

test('failed-worker: exactly 24 hours ago is recent, one millisecond more is not, and an unknown time is', () => {
  assert.deepEqual(detect({ agents: [worker({ since: NOW - 86_400_000 })] }), [
    { kind: 'failed-worker', botId: 'bot-1', agentKey: 'wk-1', since: NOW - 86_400_000 },
  ])
  assert.deepEqual(detect({ agents: [worker({ since: NOW - 86_400_001 })] }), [])
  assert.deepEqual(detect({ agents: [worker({ botId: null, since: null })] }), [
    { kind: 'failed-worker', botId: null, agentKey: 'wk-1', since: NOW },
  ])
})

test('failed-worker: attention to a failure counts whatever the state, within the same 24 hours', () => {
  const workerAttentionFailedKeys = new Set(['wk-1'])
  const kinds = (agents: Agent[]) => detect({ agents, workerAttentionFailedKeys }).map((s) => s.kind)
  for (const state of ['working', 'done', 'unknown', 'failed'] as const) assert.deepEqual(kinds([worker({ state })]), ['failed-worker'], state)
  assert.deepEqual(kinds([worker({ state: 'done', since: NOW - 86_400_000 })]), ['failed-worker'])
  assert.deepEqual(kinds([worker({ state: 'done', since: NOW - 86_400_001 })]), [])
  assert.deepEqual(kinds([worker({ key: 'wk-2', state: 'done' })]), [])
})

test('failed-worker: a worker that has not failed, and a workspace agent that has, are not', () => {
  for (const state of ['working', 'blocked', 'waiting', 'done', 'unknown'] as const) assert.deepEqual(detect({ agents: [worker({ state })] }), [], state)
  assert.deepEqual(detect({ agents: [agent({ key: 'wk-1', state: 'failed' })], workerAttentionFailedKeys: new Set(['wk-1']) }), [])
})

test('attention tells a failure in any of the six words, in any letter case, anywhere in an entry', () => {
  for (const word of ['worker_failed', 'ERROR', 'aborted', 'cancelled', 'Interrupted', 'turn-timeout']) {
    assert.equal(hasFailureAttention(['needs_review', word]), true, word)
  }
  for (const entries of [[], ['needs_review'], ['awaiting approval', '']]) assert.equal(hasFailureAttention(entries), false)
})

test('blocked-agent: only a workspace agent that is blocked', () => {
  assert.deepEqual(detect({ agents: [agent({ state: 'blocked' })] }), [
    { kind: 'blocked-agent', botId: 'bot-1', agentKey: 'ag-1', since: NOW - MINUTE },
  ])
  assert.deepEqual(detect({ agents: [agent({ botId: null, state: 'blocked', since: null })] }), [
    { kind: 'blocked-agent', botId: null, agentKey: 'ag-1', since: NOW },
  ])
  for (const state of ['working', 'waiting', 'done', 'failed', 'unknown'] as const) assert.deepEqual(detect({ agents: [agent({ state })] }), [], state)
  assert.deepEqual(detect({ agents: [worker({ state: 'blocked' })] }), [])
})

test('long-waiting: it waits exactly 24 hours, then one millisecond more', () => {
  const at = (age: number) => detect({ items: [item({ status: 'waiting', wait: { text: 'for a reply', at: NOW - age } })] })
  assert.deepEqual(at(86_400_000), [])
  assert.deepEqual(at(86_400_001), [{ kind: 'long-waiting', botId: 'bot-1', itemUid: 'item-1', since: NOW - 86_400_001 }])
})

test('long-waiting: the start of the wait counts, not the last activity; without one the last activity does', () => {
  const waits = (wait: Item['wait'], lastActivityAt: number) => detect({ items: [item({ status: 'waiting', wait, lastActivityAt })] }).map((s) => s.since)
  assert.deepEqual(waits({ text: '', at: NOW - MINUTE }, NOW - 90_000_000), [])
  assert.deepEqual(waits({ text: '', at: NOW - 90_000_000 }, NOW), [NOW - 90_000_000])
  assert.deepEqual(waits(null, NOW - 86_400_000), [])
  assert.deepEqual(waits(null, NOW - 86_400_001), [NOW - 86_400_001])
})

test('long-waiting: only an item that waits', () => {
  for (const status of ['needs_you', 'in_progress', 'planned'] as const) {
    assert.deepEqual(detect({ items: [item({ status, wait: { text: '', at: NOW - 90_000_000 } })] }), [], status)
  }
})

test('signals go by kind, then the oldest first, then by what they are about, whatever the order of the input', () => {
  const old = NOW - 100_000_000
  const input: Pick<SignalInput, 'items' | 'agents' | 'automations'> = {
    items: [
      item({ uid: 'w', status: 'waiting', lastActivityAt: old }),
      item({ uid: 'n-b', lastActivityAt: old }),
      item({ uid: 'n-a', lastActivityAt: old }),
      item({ uid: 'n-z', lastActivityAt: old - 1 }),
      item({ uid: 'p', botId: 'bot-9', status: 'in_progress', lastActivityAt: old }),
    ],
    agents: [
      agent({ key: 'ag-b', state: 'blocked' }), agent({ key: 'ag-a', state: 'blocked' }), worker({ key: 'wk-b' }), worker({ key: 'wk-a' }),
    ],
    automations: [automation({ id: 'auto-b' }), automation({ id: 'auto-a' })],
  }
  const order = (i: typeof input) => detect(i).map((s) => `${s.kind} ${s.itemUid ?? s.automationId ?? s.agentKey}`)
  const expected = [
    'stale-needs-you n-z', 'stale-needs-you n-a', 'stale-needs-you n-b', 'orphan-in-progress p', 'failed-automation auto-a', 'failed-automation auto-b',
    'failed-worker wk-a', 'failed-worker wk-b', 'blocked-agent ag-a', 'blocked-agent ag-b', 'long-waiting w',
  ]
  assert.deepEqual(order(input), expected)
  assert.deepEqual(order({ items: [...input.items].reverse(), agents: [...input.agents].reverse(), automations: [...input.automations].reverse() }), expected)
})
