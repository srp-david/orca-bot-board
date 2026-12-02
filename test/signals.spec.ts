// The six signals' limits, on both sides (docs/design.md 6.5).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectSignals, type SignalInput } from '../src/model/signals.ts'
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
