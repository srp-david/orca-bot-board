// The six signals' limits, on both sides (docs/design.md 6.5).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectSignals, type SignalInput } from '../src/model/signals.ts'
import type { Item, Signal } from '../src/protocol.ts'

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
