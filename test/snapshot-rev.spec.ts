// AC-5: `rev` goes up only when the content changes. Left out of the comparison: `rev`, `builtAt`,
// and `lastOkAt` of sources that are ok. A failing source's `lastOkAt` counts ("not read for N
// minutes"), and the order of keys does not matter.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInput } from '../src/model/snapshot.ts'
import { build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { loadRaw } from './snapshot-fixtures.ts'

/** Short of the hub demo's next decision becoming stale: time alone can raise a signal, which is new content. */
const LATER = 600_000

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

test('time alone moves rev when it makes a decision stale', () => {
  const { raw, baseTime } = loadRaw('hub')
  const asked = Object.values(raw.items!).flatMap((r) => r!.data!.items).filter((i) => i.status === 'needs_you')
  const newest = Math.max(...asked.map((i) => i.lastActivityAt!))
  const atLimit = build(raw, null, newest + 1_800_000, build(raw, null, baseTime, null))
  assert.equal(build(raw, null, newest + 1_800_001, atLimit).rev, atLimit.rev + 1)
})

const LIMIT = 819_200
const bytesOf = (snap: Snapshot) => new TextEncoder().encode(JSON.stringify(snap)).length

/**
 * The hub demo with its open items replaced by 80 needs-you items whose questions are filled so
 * the first snapshot is exactly 800 KiB: one byte more and something must be cut.
 */
function exactlyAtLimit(): { raw: RawInput; baseTime: number } {
  const { raw, baseTime } = loadRaw('hub')
  const reads = Object.values(raw.items!).map((r) => r!.data!)
  const seed = reads.flatMap((r) => r.items).find((i) => i.status === 'needs_you')!
  for (const read of reads) {
    read.items = []
    read.counts = { needs_you: 0 }
  }
  const asks = Array.from({ length: 80 }, (_, i) => {
    const item = structuredClone(seed)
    Object.assign(item, { uid: `00000000-0000-4000-8000-6${String(i).padStart(11, '0')}`, number: i + 1 })
    item.question!.text = ''
    reads[i % reads.length].items.push(item)
    reads[i % reads.length].counts.needs_you++
    return item
  })
  let left = LIMIT - bytesOf(build(raw, null, baseTime, null))
  for (const item of asks) {
    const wide = Math.min(4000, Math.floor(left / 3))
    const narrow = Math.min(4000 - wide, left - wide * 3)
    item.question!.text = '한'.repeat(wide) + 'x'.repeat(narrow)
    left -= wide * 3 + narrow
  }
  assert.equal(left, 0)
  return { raw, baseTime }
}

test('at exactly 800 KiB and rev 9, the same reads a millisecond later keep rev 9 and every flow', () => {
  const { raw, baseTime } = exactlyAtLimit()
  const prev = { ...build(raw, null, baseTime, null), rev: 9 }
  assert.equal(bytesOf(prev), LIMIT)
  assert.ok(!prev.truncated.flows && prev.flows.length > 0)

  // Only the build time moves: the item details read covers 3 of the 80 needs-you items, so that
  // source is failing and its last good read time is content.
  const next = build(raw, null, baseTime + 1, prev)
  assert.equal(next.rev, 9)
  assert.equal(next.flows.length, prev.flows.length, 'no mail is dropped')
  assert.deepEqual(next.truncated, prev.truncated)
  assert.equal(bytesOf(next), LIMIT)
})

test('at exactly 800 KiB and rev 9, a real change goes to rev 10 and still fits, its extra digit cut from the oldest mail', () => {
  const { raw, baseTime } = exactlyAtLimit()
  const prev = { ...build(raw, null, baseTime, null), rev: 9 }
  const changed = structuredClone(raw)
  changed.bots!.data!.bots[0].name = changed.bots!.data!.bots[0].name.replace(/.$/, 'z')
  const next = build(changed, null, baseTime + 1, prev)
  assert.equal(next.rev, 10)
  assert.ok(bytesOf(next) <= LIMIT, `${bytesOf(next)} bytes`)
  assert.equal(next.truncated.flows, true)
  assert.equal(next.flows.length, prev.flows.length - 1, 'only the oldest mail goes')
  assert.deepEqual(next.flows, prev.flows.slice(0, -1))
})
