// AC-5: `rev` goes up only when the content changes. Left out of the comparison: `rev`, `builtAt`,
// and `lastOkAt` of sources that are ok. A failing source's `lastOkAt` counts ("not read for N
// minutes"), and the order of keys does not matter.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInput } from '../src/model/snapshot.ts'
import { build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { loadRaw } from './snapshot-fixtures.ts'

const LATER = 3_600_000

/** Every read's `lastOkAt` moved by `shift`: the same content, read at another time. */
function readAgain(raw: RawInput, shift: number): RawInput {
  const copy = structuredClone(raw)
  const move = (read: { lastOkAt: number | null } | null | undefined) => {
    if (read && read.lastOkAt !== null) read.lastOkAt += shift
  }
  for (const source of ['bots', 'worktrees', 'automations', 'inbox', 'workers'] as const) move(copy[source])
  for (const source of ['items', 'itemDetails', 'work', 'chats'] as const) for (const read of Object.values(copy[source] ?? {})) move(read)
  return copy
}

/** The same object with every key list reversed, recursively. */
function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)]))
  }
  return value
}

test('the first snapshot is rev 1', () => {
  const { raw, baseTime } = loadRaw('hub')
  assert.equal(build(raw, null, baseTime, null).rev, 1)
})

test('the same reads at a later time keep the rev, even with prev at rev 7', () => {
  const { raw, baseTime } = loadRaw('hub')
  const first = { ...build(raw, null, baseTime, null), rev: 7 }
  const again = build(readAgain(raw, LATER), null, baseTime + LATER, first)
  assert.equal(again.rev, 7)
  assert.equal(again.builtAt, baseTime + LATER)
  assert.ok(again.sources.every((s) => s.ok && s.lastOkAt === baseTime + LATER), 'the new read times are shown')
})

test('a prev with its keys in another order still counts as the same content', () => {
  const { raw, baseTime } = loadRaw('hub')
  const first = build(raw, null, baseTime, null)
  const reordered = reverseKeys(first) as Snapshot
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(first))
  assert.equal(build(raw, null, baseTime + LATER, reordered).rev, 1)
})

const CHANGES: [string, (raw: RawInput) => void][] = [
  ['a bot name', (raw) => { raw.bots!.data!.bots[2].name = 'bot-z' }],
  ['an item title', (raw) => { raw.items![raw.bots!.data!.bots[0].id]!.data!.items[0].title = 'changed' }],
  ['a mail subject', (raw) => { raw.inbox!.data!.messages[3].subject = 'changed' }],
  ['an agent state', (raw) => { raw.worktrees!.data!.worktrees[0].agents[0].state = 'done' }],
  ['a source failing', (raw) => { raw.workers!.error = { code: 'timeout', message: 'read timed out' } }],
]

for (const [what, change] of CHANGES) {
  test(`a change in ${what} moves rev to prev + 1`, () => {
    const { raw, baseTime } = loadRaw('hub')
    const first = build(raw, null, baseTime, null)
    const changed = readAgain(raw, LATER)
    change(changed)
    assert.equal(build(changed, null, baseTime + LATER, first).rev, 2)
  })
}

test('a failing source whose last good read moves on is a change, since it is shown', () => {
  const { raw, baseTime } = loadRaw('hub')
  raw.inbox!.error = { code: 'timeout', message: 'read timed out' }
  const first = build(raw, null, baseTime, null)
  assert.equal(build(raw, null, baseTime + LATER, first).rev, 1, 'same failure, same last good read')
  const later = structuredClone(raw)
  later.inbox!.lastOkAt = baseTime + 60_000
  assert.equal(build(later, null, baseTime + LATER, first).rev, 2)
})
