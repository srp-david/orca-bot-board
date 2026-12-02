// AC-4: a Snapshot over 800 KiB (UTF-8 JSON) is cut down: oldest flows first, then agents (idle
// before working, oldest first), then automations (turned off first, then oldest last run first),
// then non-needs-you items (oldest first). Needs-you items all stay,
// each with its whole question (up to 4000 code points), unless they alone are too big: then their
// questions are cut to 400 code points, oldest first, and `truncated.questions` is set. Last, the
// signals other than stale needs-you go, oldest first. The large
// demo is far below the limit, so these tests grow it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInput } from '../src/model/snapshot.ts'
import { agentKey, build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { rawInputFromFixture } from '../src/model/demo-input.ts'
import { loadFixture, loadRaw } from './snapshot-fixtures.ts'

const LIMIT = 819_200
const MIN = 60_000
const bytesOf = (snap: Snapshot) => new TextEncoder().encode(JSON.stringify(snap)).length

/** Hangul is 3 bytes a code point in UTF-8. */
const hangul = (codePoints: number, seed: number) =>
  Array.from({ length: codePoints }, (_, i) => String.fromCodePoint(0xac00 + ((seed * 31 + i) % 2000))).join('')

type Growth = { flows?: number; agents?: number; automations?: number; items?: number; needsYou?: number }

/**
 * The large demo with extra mail, workspace agents, automations, open items and needs-you
 * decisions, all older than the demo's own. Extra automation `i` last ran `i` minutes before the
 * oldest extra agent, and every third one is turned off.
 */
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

  const automationList = raw.automations!.data!
  const automationTemplate = automationList.automations[0]
  for (let i = 0; i < (growth.automations ?? 0); i++) {
    automationList.automations.push({
      ...automationTemplate,
      id: `00000000-0000-4000-8000-6${String(i).padStart(11, '0')}`,
      name: hangul(160, i + 5),
      enabled: i % 3 !== 0,
      lastRunAt: baseTime - (600 + i) * MIN,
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
  assert.deepEqual(snap.truncated, { items: false, flows: false, agents: false, automations: false, questions: false })
})

test('over the limit, the oldest flows go first and only flows are cut when that is enough', () => {
  const { raw, baseTime } = grownLarge({ flows: 1200 })
  const full = build({ ...raw, inbox: null }, null, baseTime, null)
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: false, automations: false, questions: false })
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
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: true, automations: false, questions: false })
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

test('when cutting flows and agents is not enough, automations go next: turned-off ones first, then oldest last run first', () => {
  const { raw, baseTime } = grownLarge({ flows: 1200, agents: 1500, automations: 1800 })
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: true, automations: true, questions: false })
  assert.equal(snap.flows.length, 0, 'all flows go before any automation')
  assert.equal(snap.agents.length, 0, 'all agents go before any automation')
  assert.equal(snap.items.length, 23, 'items untouched')

  // Every automation the input holds, with the last run time the snapshot shows: the usage
  // summary's when there is one, else the automation's own.
  const list = raw.automations!.data!
  const usage = new Map(list.items.map((u) => [u.automationId, u.usageSummary]))
  const all = list.automations.map((a) => ({ id: a.id, enabled: a.enabled, lastRunAt: usage.get(a.id)?.lastRunAt ?? a.lastRunAt }))
  assert.ok(snap.automations.length > 0 && snap.automations.length < all.length, `kept ${snap.automations.length} of ${all.length}`)
  const kept = idsOf(snap.automations, (a) => a.id)
  const removed = all.filter((a) => !kept.has(a.id))
  assert.ok(removed.some((a) => !a.enabled), 'turned-off automations are cut')
  if (removed.some((a) => a.enabled)) assert.ok(snap.automations.every((a) => a.enabled), 'a turned-on automation goes only after every turned-off one')
  for (const r of removed) {
    for (const k of snap.automations.filter((a) => a.enabled === r.enabled)) {
      assert.ok((r.lastRunAt ?? -Infinity) <= (k.lastRunAt ?? -Infinity), 'within the same kind, the oldest last run goes first')
    }
  }
  // The demo's own automations ran last. Its three turned-on ones stay; its turned-off one goes,
  // newer than every extra one though it is.
  const demo = list.automations.slice(0, 4)
  assert.deepEqual(demo.map((a) => [a.enabled, kept.has(a.id)]), [[true, true], [true, true], [true, true], [false, false]])
})

test('when cutting flows, agents and automations is not enough, non-needs-you items go oldest first, and needs-you items all stay whole', () => {
  const { raw, baseTime } = grownLarge({ flows: 1200, agents: 1500, automations: 300, items: 2000, needsYou: 20 })
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: true, flows: true, agents: true, automations: true, questions: false })
  assert.equal(snap.flows.length, 0)
  assert.equal(snap.agents.length, 0)
  assert.equal(snap.automations.length, 0, 'all automations go before any item')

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
  const growth = { flows: 1200, agents: 1500, automations: 300, items: 2000, needsYou: 20 }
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
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: true, automations: true, questions: true })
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
// questions, 438 items fit in 800 KiB once their questions are cut, when none is stale. Past that the
// needs-you items alone are too big; the snapshot comes back over the limit with nothing hidden.
test('up to 438 needs-you items of the hub shape fit; 439 come back over the limit, every item and its cut question kept', () => {
  const noneStale = { staleNeedsYouMinutes: 1440 }
  const fits = (() => {
    const { raw, baseTime } = manyQuestions(438)
    return build(raw, null, baseTime, null, undefined, undefined, noneStale)
  })()
  assert.ok(bytesOf(fits) <= LIMIT, `438 items: ${bytesOf(fits)} bytes`)
  assert.equal(fits.items.length, 438)

  const { raw, baseTime } = manyQuestions(439)
  const over = build(raw, null, baseTime, null, undefined, undefined, noneStale)
  assert.ok(bytesOf(over) > LIMIT, `439 items: ${bytesOf(over)} bytes`)
  assert.equal(over.items.length, 439, 'no needs-you item is dropped')
  assert.ok(over.items.every((i) => i.question!.text === hangul(399, i.number) + '…'), 'every question is cut to 400')
  assert.deepEqual(over.truncated, { items: false, flows: true, agents: true, automations: true, questions: true })
})

// Measured: 374 of the 404 are over 30 minutes old, and each has its signal.
test('with their stale signals, 404 such items fit; 405 come back over the limit, every item and its signal kept', () => {
  const built = (count: number) => {
    const { raw, baseTime } = manyQuestions(count)
    return build(raw, null, baseTime, null)
  }
  const stale = (snap: Snapshot) => snap.signals.filter((s) => s.kind === 'stale-needs-you').length
  const [fits, over] = [built(404), built(405)]
  assert.ok(bytesOf(fits) <= LIMIT, `404 items: ${bytesOf(fits)} bytes`)
  assert.ok(bytesOf(over) > LIMIT, `405 items: ${bytesOf(over)} bytes`)
  assert.deepEqual([fits.items.length, stale(fits), over.items.length, stale(over)], [404, 374, 405, 375])
  assert.ok(over.signals.every((s) => s.kind === 'stale-needs-you'), 'the other signals went')
})

/**
 * The review's case: the hub demo with no open item at all and `count` automations, each named 160
 * code points, read through the fixture the way a real `automations list --json` reply comes in.
 * Automation `i` last ran `i` minutes before the demo's own, and every third one is turned off.
 */
function manyAutomations(count: number): { raw: RawInput; baseTime: number } {
  const fixture = loadFixture('hub')
  const env = fixture.responses['automations list --json'] as {
    result: { automations: Record<string, unknown>[]; items: Record<string, unknown>[] }
  }
  const template = env.result.automations[0]
  const usage = env.result.items[0]
  env.result.automations = Array.from({ length: count }, (_, i) => ({
    ...template,
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    name: '가'.repeat(155) + String(i).padStart(5, '0'),
    enabled: i % 3 !== 0,
    lastRunAt: fixture.baseTime - (i + 1) * MIN,
  }))
  env.result.items = env.result.automations.map((a) => ({
    ...usage,
    automationId: a.id,
    usageSummary: { ...(usage.usageSummary as object), lastRunAt: a.lastRunAt },
  }))
  for (const [key, reply] of Object.entries(fixture.responses)) {
    if (!key.startsWith('bot item list ')) continue
    const result = (reply as { result: { items: unknown[]; counts: Record<string, number> } }).result
    result.items = []
    result.counts = { done: 0 }
  }
  return { raw: rawInputFromFixture(fixture), baseTime: fixture.baseTime }
}

test('with no needs-you item, 1,800 automations named 160 characters are cut to 800 KiB and truncated.automations is set', () => {
  const { raw, baseTime } = manyAutomations(1800)
  assert.equal(raw.automations!.error, null)
  const snap = build(raw, null, baseTime, null)
  assert.equal(snap.score.needsYou, 0)
  assert.equal(snap.items.length, 0)
  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.equal(snap.truncated.automations, true)
  assert.ok(snap.automations.length > 0 && snap.automations.length < 1800, `kept ${snap.automations.length} automations`)
})

/**
 * 40 needs-you items, 1 to 40 minutes old, and `count` automations whose last run failed, automation
 * `i` `i` minutes before the base time.
 */
function manyFailures(count: number): { raw: RawInput; baseTime: number } {
  const { raw, baseTime } = manyQuestions(40)
  const list = raw.automations!.data!
  const [template, usage] = [list.automations[0], list.items[0]]
  const idOf = (i: number) => `00000000-0000-4000-8000-5${String(i).padStart(11, '0')}`
  list.automations = Array.from({ length: count }, (_, i) => ({ ...template, id: idOf(i) }))
  list.items = list.automations.map((a, i) => ({
    ...usage, automationId: a.id, usageSummary: { ...usage.usageSummary!, lastRunStatus: 'failed', lastRunAt: baseTime - i * MIN },
  }))
  return { raw, baseTime }
}

test('signals stay whole while anything else can go, and the score counts those of the cut automations', () => {
  const { raw, baseTime } = manyFailures(2000)
  const snap = build(raw, null, baseTime, null)
  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.equal(snap.truncated.automations, true)
  const failed = snap.signals.filter((s) => s.kind === 'failed-automation')
  assert.equal(failed.length, 2000)
  assert.equal(snap.score.failed, 2000 + snap.signals.filter((s) => s.kind === 'failed-worker').length)
})

test('when nothing else is left, signals go oldest first; a stale decision keeps its signal, and the score its count', () => {
  const { raw, baseTime } = manyFailures(6000)
  const snap = build(raw, null, baseTime, null)

  assert.ok(bytesOf(snap) <= LIMIT, `${bytesOf(snap)} bytes`)
  assert.deepEqual(snap.truncated, { items: false, flows: true, agents: true, automations: true, questions: true })
  assert.deepEqual(snap.signals.filter((s) => s.kind === 'stale-needs-you').map((s) => (baseTime - s.since) / MIN), [40, 39, 38, 37, 36, 35, 34, 33, 32, 31])
  const kept = snap.signals.filter((s) => s.kind === 'failed-automation').map((s) => (baseTime - s.since) / MIN)
  assert.ok(kept.length > 0 && kept.length < 6000, `kept ${kept.length}`)
  assert.deepEqual([...kept].sort((a, b) => a - b), Array.from(kept, (_, i) => i), 'the newest ones')
  assert.ok(snap.score.failed >= 6000)
  assert.ok(LIMIT - bytesOf(snap) < 400, 'no more is cut than needed')
})
