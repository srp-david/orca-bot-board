// AC-4: a Snapshot over 800 KiB (UTF-8 JSON) is cut down: oldest flows first, then agents (idle
// before working, oldest first), then non-needs-you items (oldest first). Needs-you items all stay,
// each with its whole question (up to 4000 code points), unless they alone are too big: then their
// questions are cut to 400 code points, oldest first, and `truncated.questions` is set. The large
// demo is far below the limit, so these tests grow it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInput } from '../src/model/snapshot.ts'
import { agentKey, build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { loadRaw } from './snapshot-fixtures.ts'

const LIMIT = 819_200
const MIN = 60_000
const bytesOf = (snap: Snapshot) => new TextEncoder().encode(JSON.stringify(snap)).length

/** Hangul is 3 bytes a code point in UTF-8. */
const hangul = (codePoints: number, seed: number) =>
  Array.from({ length: codePoints }, (_, i) => String.fromCodePoint(0xac00 + ((seed * 31 + i) % 2000))).join('')

type Growth = { flows?: number; agents?: number; items?: number; needsYou?: number }

/** The large demo with extra mail, workspace agents, open items and needs-you decisions, all older than the demo's own. */
function grownLarge(growth: Growth): { raw: RawInput; baseTime: number } {
  const { raw, baseTime } = loadRaw('large')
  const bots = raw.bots!.data!.bots
  const messages = raw.inbox!.data!.messages
  const template = messages[0]
  for (let i = 0; i < (growth.flows ?? 0); i++) {
    messages.push({
      ...template,
      id: `msg_9${String(i).padStart(5, '0')}`,
      sequence: 10_000 + i,
      created_at: new Date(baseTime - (200 + i) * MIN).toISOString(),
      subject: hangul(120, i),
      body: hangul(160, i + 1),
    })
  }

  const worktree = raw.worktrees!.data!.worktrees[0]
  const agentTemplate = worktree.agents[0]
  for (let i = 0; i < (growth.agents ?? 0); i++) {
    worktree.agents.push({
      ...agentTemplate,
      paneKey: `pane-${i}`,
      state: i % 3 === 0 ? 'working' : 'done',
      stateStartedAt: baseTime - (300 + i) * MIN,
      taskTitle: hangul(120, i + 2),
    })
  }

  let number = 1000
  const list = raw.items![bots[10].id]!.data!.items
  const itemTemplate = list[0]
  for (let i = 0; i < (growth.items ?? 0); i++) {
    list.push({
      ...itemTemplate,
      uid: `00000000-0000-4000-8000-9${String(i).padStart(11, '0')}`,
      number: number++,
      status: i % 2 === 0 ? 'planned' : 'in_progress',
      title: hangul(140, i + 3),
      question: null,
      lastActivityAt: baseTime - (400 + i) * MIN,
    })
  }
  const asking = raw.items![bots[0].id]!.data!.items
  const askTemplate = asking.find((it) => it.status === 'needs_you')!
  for (let i = 0; i < (growth.needsYou ?? 0); i++) {
    asking.push({
      ...askTemplate,
      uid: `00000000-0000-4000-8000-8${String(i).padStart(11, '0')}`,
      number: number++,
      question: { ...askTemplate.question!, eventId: `ev_big_${i}`, text: hangul(4100, i + 4) },
      lastActivityAt: baseTime - (500 + i) * MIN,
    })
  }
  return { raw, baseTime }
}

const idsOf = <T>(list: T[], id: (x: T) => string) => new Set(list.map(id))

test('the large demo is under 800 KiB and nothing is cut', () => {
  const { raw, baseTime } = loadRaw('large')
  const snap = build(raw, null, baseTime, null)
  assert.ok(bytesOf(snap) < LIMIT, `large demo is ${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: false, flows: false, agents: false, questions: false })
})

test('over the limit, the oldest flows go first and only flows are cut when that is enough', () => {
  const { raw, baseTime } = grownLarge({ flows: 1200 })
  const full = build({ ...raw, inbox: null }, null, baseTime, null)
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: false, questions: false })
  assert.equal(snap.agents.length, full.agents.length, 'agents untouched')
  assert.equal(snap.items.length, full.items.length, 'items untouched')
  assert.ok(snap.flows.length > 38 && snap.flows.length < 38 + 1200, `kept ${snap.flows.length} flows`)

  const kept = idsOf(snap.flows, (f) => f.id)
  const removedAt = raw.inbox!.data!.messages.filter((m) => !kept.has(m.id)).map((m) => Date.parse(m.created_at))
  const oldestKept = Math.min(...snap.flows.map((f) => f.at))
  assert.ok(removedAt.every((at) => at <= oldestKept), 'every removed flow is older than every kept one')
})

test('when cutting all flows is not enough, agents go next: idle ones first, oldest first', () => {
  const { raw, baseTime } = grownLarge({ flows: 1200, agents: 1500 })
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: true, questions: false })
  assert.equal(snap.flows.length, 0, 'all flows go before any agent')
  assert.equal(snap.items.length, 23, 'items untouched')

  // Every agent the input holds: workspace agents straight from the input (a build would cut
  // them), workers from a build without workspaces.
  const fromWorkspaces = raw.worktrees!.data!.worktrees.flatMap((w) =>
    w.agents.map((a) => ({ key: agentKey('agent', a.paneKey), state: a.state, since: a.stateStartedAt })),
  )
  const workers = build({ ...raw, worktrees: null, inbox: null }, null, baseTime, null).agents
  assert.deepEqual(new Set(workers.map((a) => a.kind)), new Set(['worker']))
  const all: { key: string; state: string; since: number | null }[] = [...fromWorkspaces, ...workers]
  assert.ok(snap.agents.length > 0 && snap.agents.length < all.length, `kept ${snap.agents.length} of ${all.length} agents`)
  const kept = idsOf(snap.agents, (a) => a.key)
  const removed = all.filter((a) => !kept.has(a.key))
  const isWorking = (a: { state: string }) => a.state === 'working'
  if (removed.some(isWorking)) assert.ok(snap.agents.every(isWorking), 'a working agent goes only after every idle one')
  for (const r of removed) {
    for (const k of snap.agents.filter((a) => isWorking(a) === isWorking(r))) {
      assert.ok((r.since ?? -Infinity) <= (k.since ?? -Infinity), 'within the same kind, older agents go first')
    }
  }
})

test('when cutting flows and agents is not enough, non-needs-you items go oldest first, and needs-you items all stay whole', () => {
  const { raw, baseTime } = grownLarge({ flows: 1200, agents: 1500, items: 2000, needsYou: 20 })
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: true, flows: true, agents: true, questions: false })
  assert.equal(snap.flows.length, 0)
  assert.equal(snap.agents.length, 0)

  const needsYou = snap.items.filter((i) => i.status === 'needs_you')
  assert.equal(needsYou.length, 3 + 20, 'every needs-you item stays')
  const big = needsYou.filter((i) => i.question?.eventId.startsWith('ev_big_'))
  assert.equal(big.length, 20)
  for (const item of big) {
    const text = item.question!.text
    assert.equal([...text].length, 4000, 'the question keeps 4000 code points')
    assert.ok(text.endsWith('…'), 'and is marked as cut')
  }

  const kept = snap.items.filter((i) => i.status !== 'needs_you')
  assert.ok(kept.length > 0, `kept ${kept.length} other items`)
  const keptUids = idsOf(kept, (i) => i.uid)
  const allOthers = Object.values(raw.items!).flatMap((r) => r!.data!.items).filter((i) => ['in_progress', 'waiting', 'planned'].includes(i.status))
  const removed = allOthers.filter((i) => !keptUids.has(i.uid))
  assert.ok(removed.length > 0)
  const oldestKept = Math.min(...kept.map((i) => i.lastActivityAt))
  assert.ok(removed.every((i) => (i.lastActivityAt ?? 0) <= oldestKept), 'every removed item is older than every kept one')
})

test('cutting is deterministic: the same input gives the same snapshot', () => {
  const growth = { flows: 1200, agents: 1500, items: 2000, needsYou: 20 }
  const a = grownLarge(growth)
  const b = grownLarge(growth)
  assert.equal(JSON.stringify(build(a.raw, null, a.baseTime, null)), JSON.stringify(build(b.raw, null, b.baseTime, null)))
})

/**
 * The hub demo with its open items replaced by `count` needs-you items spread over its six bots,
 * item 1 the oldest, each asking a question of 4000 Hangul code points (12,000 bytes).
 */
function manyQuestions(count: number): { raw: RawInput; baseTime: number } {
  const { raw, baseTime } = loadRaw('hub')
  const reads = Object.values(raw.items!).map((r) => r!.data!)
  const seed = reads.flatMap((r) => r.items).find((i) => i.status === 'needs_you')!
  for (const read of reads) {
    read.items = []
    read.counts = { needs_you: 0 }
  }
  for (let n = 1; n <= count; n++) {
    const read = reads[(n - 1) % reads.length]
    read.items.push({
      ...structuredClone(seed),
      uid: `00000000-0000-4000-8000-7${String(n).padStart(11, '0')}`,
      number: n,
      question: { ...structuredClone(seed.question!), eventId: `ev_q_${n}`, text: hangul(4000, n) },
      lastActivityAt: baseTime - (count + 1 - n) * MIN,
    })
    read.counts.needs_you++
  }
  return { raw, baseTime }
}

test('when only needs-you items are left, their questions shrink to 400 code points, oldest first, and every item stays', () => {
  const { raw, baseTime } = manyQuestions(90)
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: true, questions: true })
  assert.deepEqual(snap.items.map((i) => i.number), Array.from({ length: 90 }, (_, i) => i + 1), 'all 90 needs-you items stay, oldest first')

  const short = snap.items.filter((i) => [...i.question!.text].length === 400)
  const whole = snap.items.filter((i) => [...i.question!.text].length === 4000)
  assert.equal(short.length + whole.length, 90, 'a question is either whole or cut to 400')
  assert.ok(short.length > 0 && whole.length > 0, `${short.length} cut, ${whole.length} whole`)
  for (const item of short) assert.equal(item.question!.text, hangul(399, item.number) + '…')
  for (const item of whole) assert.equal(item.question!.text, hangul(4000, item.number))
  assert.ok(Math.max(...short.map((i) => i.number)) < Math.min(...whole.map((i) => i.number)), 'the oldest questions are cut first')

  const seed = build(loadRaw('hub').raw, null, baseTime, null).items.find((i) => i.status === 'needs_you')!.question!
  for (const item of snap.items) {
    assert.equal(item.question!.gist, seed.gist)
    assert.deepEqual(item.question!.decisions, seed.decisions)
  }
})

test('a snapshot that fits keeps every question whole and questions unflagged', () => {
  const { raw, baseTime } = manyQuestions(20)
  const snap = build(raw, null, baseTime, null)
  assert.equal(snap.truncated.questions, false)
  assert.ok(snap.items.every((i) => i.question!.text === hangul(4000, i.number)))
})

// Measured: with the hub's needs-you item (one decision, three replies) and 4000-code-point
// questions, 438 items fit in 800 KiB once their questions are cut. Past that the needs-you items
// alone are too big; the snapshot comes back over the limit with nothing hidden.
test('up to 438 needs-you items of the hub shape fit; 439 come back over the limit, every item and its cut question kept', () => {
  const fits = (() => {
    const { raw, baseTime } = manyQuestions(438)
    return build(raw, null, baseTime, null)
  })()
  assert.ok(bytesOf(fits) <= LIMIT, `438 items: ${bytesOf(fits)} bytes`)
  assert.equal(fits.items.length, 438)

  const { raw, baseTime } = manyQuestions(439)
  const over = build(raw, null, baseTime, null)
  assert.ok(bytesOf(over) > LIMIT, `439 items: ${bytesOf(over)} bytes`)
  assert.equal(over.items.length, 439, 'no needs-you item is dropped')
  assert.ok(over.items.every((i) => i.question!.text === hangul(399, i.number) + '…'), 'every question is cut to 400')
  assert.deepEqual(over.truncated, { items: false, flows: true, agents: true, questions: true })
})
