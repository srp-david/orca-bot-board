// Smaller rules of the Snapshot model that the demo data does not exercise on its own.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BotAvatarMeta } from '../src/avatars.ts'
import { agentKey, build } from '../src/model/snapshot.ts'
import type { Edge, Item, Snapshot } from '../src/protocol.ts'
import { SCENARIOS, loadRaw, type Scenario } from './snapshot-fixtures.ts'

test('a reply has detail only when the CLI gave one, and a decision without multi is single choice', () => {
  const { raw, baseTime } = loadRaw('hub')
  const decision = raw.items![raw.bots!.data!.bots[0].id]!.data!.items[0].question!.decisions[0]
  decision.replies[0].detail = '트래픽이 가장 적은 시간대'
  const replies = build(raw, null, baseTime, null).items.find((i) => i.number === 1)!.question!.decisions[0]
  assert.deepEqual(replies, {
    question: '배포 창을 언제로 잡을까요?',
    replies: [
      { label: '오늘 저녁', detail: '트래픽이 가장 적은 시간대', recommended: true },
      { label: '내일 오전', recommended: false },
      { label: '다음 주', recommended: false },
    ],
    multi: false,
  })
  assert.equal(Object.hasOwn(replies.replies[1], 'detail'), false)
})

test('relation edges pass through to graph.edges, except those naming a bot the snapshot does not have', () => {
  const { raw, baseTime } = loadRaw('hub')
  const [hub, botA, botB] = raw.bots!.data!.bots.map((b) => b.id)
  const edges: Edge[] = [
    { from: hub, to: botA, kind: 'delegates', score: 6, mutual: false, primary: true, lastAt: baseTime },
    { from: botB, to: hub, kind: 'asks', score: 1, mutual: true, primary: false, lastAt: baseTime - 1 },
    { from: hub, to: '00000000-0000-4000-8000-0000000fffff', kind: 'delegates', score: 3, mutual: false, primary: true, lastAt: baseTime },
  ]
  const snap = build(raw, { edges, structure: 'hub' }, baseTime, null)
  assert.deepEqual(snap.graph, { edges: edges.slice(0, 2), structure: 'hub' })
  assert.deepEqual(build(raw, null, baseTime, null).graph, { edges: [], structure: 'flat' })
  assert.ok(snap.bots.every((b) => b.avatarKey === null))
  assert.ok(snap.items.every((i) => i.related.length === 0))
})

test('agent keys are short, stable, and never the same for an agent and a worker with the same id', () => {
  assert.match(agentKey('agent', 'pane-1'), /^ag-[0-9a-f]{8}$/)
  assert.match(agentKey('worker', 'ctx_1'), /^wk-[0-9a-f]{8}$/)
  assert.equal(agentKey('agent', 'pane-1'), agentKey('agent', 'pane-1'))
  assert.notEqual(agentKey('agent', 'same'), agentKey('worker', 'same'))
  assert.notEqual(agentKey('agent', 'pane-1'), agentKey('agent', 'pane-2'))

  const { raw, baseTime } = loadRaw('hub')
  const paneKey = raw.worktrees!.data!.worktrees[0].agents[0].paneKey
  const dispatchId = raw.workers!.data!.workers[0].dispatchId
  const keys = build(raw, null, baseTime, null).agents.map((a) => a.key)
  assert.ok(keys.includes(agentKey('agent', paneKey)), 'the Navigator can find an agent again from its paneKey')
  assert.ok(keys.includes(agentKey('worker', dispatchId)), 'and a worker from its dispatchId')
})

test('a chat id two bots both list resolves to no bot, whatever the bot order', () => {
  const { raw, baseTime } = loadRaw('hub')
  const [a, b] = raw.bots!.data!.bots
  const chat = raw.chats![a.id]!.data!.chats[0]
  raw.chats![b.id]!.data!.chats.push({ ...chat })
  const message = raw.inbox!.data!.messages[0]
  message.from_handle = `orca_session_id:${chat.id}`
  const fromOf = () => build(raw, null, baseTime, null).flows.find((f) => f.id === message.id)!.from
  const forward = fromOf()
  raw.bots!.data!.bots.reverse()
  assert.deepEqual(forward, { kind: 'unknown' })
  assert.deepEqual(fromOf(), { kind: 'unknown' })
})

test('a chat id one bot lists twice still resolves to that bot', () => {
  const { raw, baseTime } = loadRaw('hub')
  const a = raw.bots!.data!.bots[0]
  const chats = raw.chats![a.id]!.data!.chats
  chats.push({ ...chats[0] })
  const message = raw.inbox!.data!.messages[0]
  message.from_handle = `orca_session_id:${chats[0].id}`
  const fromOf = () => build(raw, null, baseTime, null).flows.find((f) => f.id === message.id)!.from
  assert.deepEqual(fromOf(), { kind: 'bot', botId: a.id })
  raw.bots!.data!.bots.reverse()
  assert.deepEqual(fromOf(), { kind: 'bot', botId: a.id })
})

/** Worker `state`, `liveness`, `outcome` from `orchestration worker-list`, and the agent state shown. */
const WORKER_STATES: [string, string | null, string | null, string][] = [
  ['ready', 'live', 'in_progress', 'working'],
  ['ready', 'live', null, 'working'],
  ['ready', 'future', 'in_progress', 'unknown'],
  ['ready', null, 'in_progress', 'unknown'],
  ['ready', null, null, 'unknown'],
  ['ready', 'exited', 'success', 'done'],
  ['ready', 'exited', 'failed', 'failed'],
  ['ready', 'exited', 'in_progress', 'unknown'],
  ['ready', 'exited', null, 'unknown'],
  ['succeeded', 'exited', null, 'done'],
  ['stopped', 'exited', null, 'done'],
  ['failed', 'exited', 'failed', 'failed'],
  ['future', 'live', null, 'unknown'],
]

for (const [state, liveness, outcome, shown] of WORKER_STATES) {
  test(`a worker ${state}, liveness ${liveness ?? 'missing'}, outcome ${outcome ?? 'missing'} shows as ${shown}`, () => {
    const { raw, baseTime } = loadRaw('hub')
    const worker = raw.workers!.data!.workers[0]
    Object.assign(worker, { state, liveness, outcome })
    const agent = build(raw, null, baseTime, null).agents.find((a) => a.key === agentKey('worker', worker.dispatchId))!
    assert.equal(agent.state, shown)
  })
}

test('Bot.home is whether homeBotIds holds the bot; left out, whether it has a home worktree', () => {
  const { raw, baseTime } = loadRaw('hub')
  const homes = (homeBotIds?: ReadonlySet<string>) =>
    build(raw, null, baseTime, null, homeBotIds).bots.flatMap((b) => (b.home ? [b.id] : []))
  const all = homes()
  assert.equal(all.length, 6)
  assert.deepEqual(homes(new Set()), [])
  assert.deepEqual(homes(new Set([all[2]!])), [all[2]])
  const withoutWorktrees = build({ ...raw, worktrees: null }, null, baseTime, null)
  assert.ok(withoutWorktrees.bots.every((b) => !b.home))
})

test('Bot.avatarKey and Bot.fallback come from the avatars given; left out, no key and the first letter', () => {
  const { raw, baseTime } = loadRaw('hub')
  const [first, second, third, fourth] = raw.bots!.data!.bots.map((b) => b.id)
  raw.bots!.data!.bots[1]!.name = 'éclair'
  const shown = (avatars?: ReadonlyMap<string, BotAvatarMeta>) =>
    build(raw, null, baseTime, null, undefined, avatars).bots.slice(0, 4).map((b) => [b.id, b.avatarKey, b.fallback])
  const plain = [[first, null, 'H'], [second, null, 'é'], [third, null, 'B'], [fourth, null, 'B']]
  assert.deepEqual(shown(), plain)
  assert.deepEqual(shown(new Map()), plain)
  const avatars = new Map<string, BotAvatarMeta>([
    [first!, { avatarKey: 'mascot:A1' }], [second!, { avatarKey: `upload:${second}:v1` }], [third!, { avatarKey: null, fallback: '🦊' }], [fourth!, { avatarKey: null }],
  ])
  assert.deepEqual(shown(avatars), [[first, 'mascot:A1', 'H'], [second, `upload:${second}:v1`, 'é'], [third, null, '🦊'], [fourth, null, 'B']])
})

test('a new avatar is new content: the rev moves once', () => {
  const { raw, baseTime } = loadRaw('hub')
  const id = raw.bots!.data!.bots[0]!.id
  const before = build(raw, null, baseTime, null)
  const avatars = new Map([[id, { avatarKey: 'mascot:A1' }]])
  const after = build(raw, null, baseTime, before, undefined, avatars)
  assert.equal(after.rev, before.rev + 1)
  assert.equal(build(raw, null, baseTime + 1, after, undefined, avatars).rev, after.rev)
})

const MINUTE = 60_000

function hubAged(age: number) {
  const { raw, baseTime } = loadRaw('hub')
  for (const read of Object.values(raw.items!)) {
    for (const item of read!.data!.items) {
      item.lastActivityAt = baseTime - age
      item.wait = null
    }
  }
  return { raw, baseTime }
}

test('a decision is stale by the minutes given, 30 when none are', () => {
  const stale = (age: number, options?: { staleNeedsYouMinutes?: number }) => {
    const { raw, baseTime } = hubAged(age)
    const signals = build(raw, null, baseTime, null, undefined, undefined, options).signals.filter((s) => s.kind === 'stale-needs-you')
    return signals.map((s) => s.thresholdMinutes)
  }
  assert.deepEqual(stale(30 * MINUTE), [])
  assert.deepEqual(stale(30 * MINUTE + 1), [30, 30, 30, 30])
  assert.deepEqual(stale(30 * MINUTE, { staleNeedsYouMinutes: 15 }), [15, 15, 15, 15])
  assert.deepEqual(stale(15 * MINUTE, { staleNeedsYouMinutes: 15 }), [])
})

test("an automation's last run is a signal only when its word tells a failure; any word not known is unknown and is not", () => {
  const { raw, baseTime } = loadRaw('hub')
  const { automations, items } = raw.automations!.data!
  const read = (status: string | null) => {
    items.find((u) => u.automationId === automations[0]!.id)!.usageSummary!.lastRunStatus = status
    const { automations: shown, signals, score } = build(raw, null, baseTime, null)
    const signal = signals.some((s) => s.kind === 'failed-automation' && s.automationId === automations[0]!.id)
    return { lastRun: shown[0]!.lastRun, signal, failed: score.failed }
  }
  const quiet = read('completed')
  assert.deepEqual(quiet, { lastRun: 'ok', signal: false, failed: quiet.failed })
  for (const status of ['queued', 'running', 'paused', 'mystery_status', '', null]) {
    assert.deepEqual(read(status), { lastRun: 'unknown', signal: false, failed: quiet.failed }, String(status))
  }
  for (const status of ['skipped', 'skipped_offline']) assert.deepEqual(read(status), { lastRun: 'skipped', signal: false, failed: quiet.failed }, status)
  for (const status of ['failed', 'run_error', 'TIMEOUT']) {
    assert.deepEqual(read(status), { lastRun: 'failed', signal: true, failed: quiet.failed + 1 }, status)
  }
})

function withFirstWorker(change: { state?: string; outcome?: string | null; attention?: string[]; age?: number }) {
  const { raw, baseTime } = loadRaw('hub')
  const { age, ...rest } = change
  const worker = raw.workers!.data!.workers[0]!
  Object.assign(worker, { state: 'ready', liveness: 'live', outcome: 'in_progress', ...rest })
  const works = Object.values(raw.work!).flatMap((read) => read!.data!.items)
  Object.assign(works[0]!, { dispatchId: worker.dispatchId, startedAt: age === undefined ? null : baseTime - age })
  const snapshot = build(raw, null, baseTime, null)
  const key = agentKey('worker', worker.dispatchId)
  return {
    state: snapshot.agents.find((a) => a.key === key)!.state,
    signal: snapshot.signals.find((s) => s.kind === 'failed-worker' && s.agentKey === key),
    failed: snapshot.score.failed,
  }
}

test('attention to a failure makes a worker a failed one in the signals and the score, and leaves its state', () => {
  const well = withFirstWorker({ age: MINUTE })
  assert.equal(well.signal, undefined)
  assert.equal(withFirstWorker({ age: MINUTE, attention: ['needs_review'] }).failed, well.failed)
  const told = withFirstWorker({ age: MINUTE, attention: ['worker_interrupted'] })
  assert.deepEqual([told.state, told.signal?.kind, told.failed], ['working', 'failed-worker', well.failed + 1])
})

test('a worker that failed over 24 hours ago is not counted any more', () => {
  const recent = withFirstWorker({ state: 'failed', age: 24 * 60 * MINUTE })
  const old = withFirstWorker({ state: 'failed', age: 24 * 60 * MINUTE + 1 })
  assert.deepEqual([recent.state, old.state, recent.signal !== undefined, old.signal], ['failed', 'failed', true, undefined])
  assert.equal(recent.failed, old.failed + 1)
})

test('an item with a working linked worker is not an orphan; the link is told by the dispatch', () => {
  const { raw, baseTime } = hubAged(61 * MINUTE)
  raw.worktrees!.data!.worktrees = []
  const worker = raw.workers!.data!.workers[0]!
  Object.assign(worker, { state: 'ready', liveness: 'live', outcome: 'in_progress' })
  for (const read of Object.values(raw.work!)) read!.data!.items = []
  const items = Object.values(raw.items!).flatMap((read) => read!.data!.items)
  const orphan = items.find((i) => i.status === 'in_progress')!
  const isOrphan = () => build(raw, null, baseTime, null).signals.some((s) => s.kind === 'orphan-in-progress' && s.itemUid === orphan.uid)
  orphan.links = []
  assert.equal(isOrphan(), true)
  orphan.links = [{ kind: 'dispatch', ref: worker.dispatchId, state: null, title: null, active: true }]
  assert.equal(isOrphan(), false)
})

test('a signal with no time of its own does not make the same reads new content', () => {
  const { raw, baseTime } = loadRaw('hub')
  const worker = raw.workers!.data!.workers[0]!
  Object.assign(worker, { state: 'failed' })
  for (const read of Object.values(raw.work!)) read!.data!.items = []
  const first = build(raw, null, baseTime, null)
  assert.ok(first.signals.some((s) => s.kind === 'failed-worker' && s.since === baseTime))
  assert.equal(build(raw, null, baseTime + 1, first).rev, first.rev)
})

function linkedRaw(scenario: Scenario) {
  const { raw, baseTime } = loadRaw(scenario)
  const items = Object.values(raw.items!).flatMap((read) => read!.data!.items)
  const open = items.filter((i) => ['needs_you', 'in_progress', 'waiting', 'planned'].includes(i.status))
  for (const i of open.slice(0, 2)) i.links.push({ kind: 'pr', ref: 'https://example.test/pull/1', state: 'open', title: null, active: true })
  for (const i of open.slice(1)) i.title = `${i.title} #${open[0]!.number}`
  raw.inbox!.data!.messages[0]!.payload = JSON.stringify({ itemNumbers: open.map((i) => i.number) })
  raw.inbox!.data!.messages[0]!.from_handle = 'term_unknown'
  raw.inbox!.data!.messages[0]!.to_handle = 'term_unknown'
  return { raw, baseTime, open }
}

const withLinks = { correlateItems: true }

const linksOf = (snap: Snapshot) => snap.items.filter((i) => i.related.length > 0 || i.relatedConfidence !== undefined)

const withoutLinks = (snap: Snapshot): Snapshot => ({
  ...snap,
  items: snap.items.map(({ relatedConfidence: _, ...item }) => ({ ...item, related: [] })),
})

test('AC-3: with correlateItems on, each linked item has its links and how sure each is; one with none has no confidence key', () => {
  const { raw, baseTime, open } = linkedRaw('hub')
  open[6]!.title = 'linked to nothing'
  raw.inbox!.data!.messages[0]!.payload = JSON.stringify({ itemNumbers: [open[2]!.number, open[3]!.number] })
  const built = new Map(build(raw, null, baseTime, null, undefined, undefined, withLinks).items.map((i) => [i.uid, i]))
  const shown = (i: number) => built.get(open[i]!.uid)!
  const uid = (i: number) => open[i]!.uid
  assert.deepEqual(shown(1).related, [uid(0)])
  assert.deepEqual(shown(1).relatedConfidence, { [uid(0)]: 'high' })
  assert.deepEqual(shown(2).related, [uid(3), uid(0)])
  assert.deepEqual(shown(2).relatedConfidence, { [uid(3)]: 'medium', [uid(0)]: 'low' })
  assert.deepEqual(shown(0).related, [uid(1), ...[2, 3, 4, 5].map(uid).sort()])
  assert.deepEqual(shown(6).related, [])
  assert.equal(Object.hasOwn(shown(6), 'relatedConfidence'), false)
})

/** The flat demo with no evidence but the titles given to its first items, which get these numbers. */
function titledRaw(rows: { number: number; title: string }[]) {
  const { raw, baseTime } = loadRaw('flat')
  raw.inbox!.data!.messages = []
  for (const i of Object.values(raw.items!).flatMap((read) => read!.data!.items)) Object.assign(i, { title: '', madeBy: null, links: [] })
  const open = build(raw, null, baseTime, null).items
  assert.ok(open.length >= rows.length)
  const byUid = new Map(Object.values(raw.items!).flatMap((read) => read!.data!.items).map((i) => [i.uid, i]))
  for (const [i, row] of rows.entries()) Object.assign(byUid.get(open[i]!.uid)!, row)
  const items = build(raw, null, baseTime, null, undefined, undefined, withLinks).items
  const shown = (number: number) => items.find((i) => i.number === number)!
  const numbersOf = (number: number) => shown(number).related.map((uid) => items.find((i) => i.uid === uid)!.number)
  return { raw, baseTime, shown, numbersOf }
}

for (const [cut, title] of [
  ['#12…', `${'a'.repeat(135)} #1234`], ['item 12…', `${'a'.repeat(131)} item 1234`],
] as const) {
  test(`AC-3: a title cut to 140 ending in "${cut}" names the item its whole title does, 1234, not 12`, () => {
    const { shown, numbersOf } = titledRaw([{ number: 7, title }, { number: 12, title: '' }, { number: 1234, title: '' }])
    assert.ok(shown(7).title.endsWith(cut), shown(7).title)
    assert.equal([...shown(7).title].length, 140)
    assert.deepEqual(numbersOf(7), [1234])
    assert.deepEqual(shown(7).relatedConfidence, { [shown(1234).uid]: 'low' })
    assert.deepEqual([numbersOf(12), numbersOf(1234)], [[], [7]])
  })
}

test('AC-3: a number past the cut of a title links, but not one inside a local path, which is hidden', () => {
  const { shown, numbersOf } = titledRaw([
    { number: 7, title: `${'a'.repeat(200)} #1234 ~/jobs/(#12)` }, { number: 12, title: '' }, { number: 1234, title: '' },
  ])
  assert.equal([...shown(7).title].length, 140)
  assert.deepEqual(numbersOf(7), [1234])
})

for (const [those, second, linked] of [
  ['one row has', null, true],
  ['two bots list the one item that has', 'the same item', true],
  ['two items share', 'another item', false],
] as const) {
  test(`AC-3: mail between no known bots ${linked ? 'links medium' : 'does not link'} by a number that ${those}`, () => {
    const { raw, baseTime } = loadRaw('flat')
    const lists = Object.values(raw.items!).map((read) => read!.data!.items)
    const [first, next, third] = lists.flat()
    const plain = { ...first!, title: '', links: [], madeBy: null }
    const a = { ...plain, number: 137 }
    const b = { ...plain, uid: next!.uid, number: 246 }
    for (const list of lists) list.length = 0
    lists[0]!.push(a, b)
    if (second !== null) lists[1]!.push({ ...a, uid: second === 'the same item' ? a.uid : third!.uid })
    raw.inbox!.data!.messages.length = 1
    Object.assign(raw.inbox!.data!.messages[0]!, { payload: JSON.stringify({ itemNumbers: [137, 246] }), from_handle: 'term_x', to_handle: 'term_y' })

    const { items, flows } = build(raw, null, baseTime, null, undefined, undefined, withLinks)
    assert.deepEqual(flows.map((f) => [f.from.kind, f.to.kind, f.itemNumbers]), [['unknown', 'unknown', [137, 246]]])
    const confidencesOf = (number: number) => items.filter((i) => i.number === number).map((i) => i.relatedConfidence)
    assert.deepEqual(confidencesOf(246), [linked ? { [a.uid]: 'medium' } : undefined])
    assert.deepEqual(confidencesOf(137), Array(second === null ? 1 : 2).fill(linked ? { [b.uid]: 'medium' } : undefined))
  })
}

test('AC-1: without correlateItems, or with it off, no item has links, though the same reads would link some', () => {
  for (const scenario of SCENARIOS) {
    const { raw, baseTime } = linkedRaw(scenario)
    const on = build(raw, null, baseTime, null, undefined, undefined, withLinks)
    assert.ok(linksOf(on).length > 1, `${scenario} has links to show`)
    const plain = JSON.stringify(build(raw, null, baseTime, null))
    assert.deepEqual(linksOf(JSON.parse(plain) as Snapshot), [], scenario)
    assert.equal(JSON.stringify(build(raw, null, baseTime, null, undefined, undefined, { correlateItems: false })), plain, scenario)
    assert.equal(JSON.stringify(build(raw, null, baseTime, null, undefined, undefined, {})), plain, scenario)
  }
})

test('AC-2: correlateItems changes the links alone: every count, the score and the signals are the same', () => {
  for (const scenario of SCENARIOS) {
    const { raw, baseTime } = linkedRaw(scenario)
    const off = build(raw, null, baseTime, null)
    const on = build(raw, null, baseTime, null, undefined, undefined, withLinks)
    assert.deepEqual(on.score, off.score, scenario)
    assert.deepEqual(on.bots.map((b) => b.counts), off.bots.map((b) => b.counts), scenario)
    assert.deepEqual(on.signals, off.signals, scenario)
    assert.equal(JSON.stringify(withoutLinks(on)), JSON.stringify(off), scenario)
  }
})

test('a demo with no evidence at all is the same with correlateItems on', () => {
  const { raw, baseTime } = loadRaw('flat')
  assert.equal(JSON.stringify(build(raw, null, baseTime, null, undefined, undefined, withLinks)), JSON.stringify(build(raw, null, baseTime, null)))
})

test('links are content: the rev moves when they come or go, and stays while they are the same', () => {
  const { raw, baseTime } = linkedRaw('hub')
  const off = build(raw, null, baseTime, null)
  const on = build(raw, null, baseTime, off, undefined, undefined, withLinks)
  assert.equal(on.rev, off.rev + 1)
  assert.equal(build(raw, null, baseTime + 1, on, undefined, undefined, withLinks).rev, on.rev)
  assert.equal(build(raw, null, baseTime, on).rev, on.rev + 1)
})

test('AC-4: whatever the bots are called and do, the links are the same', () => {
  const linked = (rename: (i: number) => { name: string; specialty: string }) => {
    const { raw, baseTime } = linkedRaw('hub')
    for (const [i, bot] of raw.bots!.data!.bots.entries()) Object.assign(bot, rename(i))
    const links = (i: Item) => [i.uid, i.related, i.relatedConfidence]
    return build(raw, null, baseTime, null, undefined, undefined, withLinks).items.map(links)
  }
  const names = ['hub', 'lead', 'manager', 'coordinator', 'planner', 'worker']
  const before = linked((i) => ({ name: `x-${i}-q7`, specialty: '' }))
  assert.deepEqual(linked((i) => ({ name: names[i]!, specialty: names[i]! })), before)
  assert.deepEqual(linked((i) => ({ name: names[5 - i]!, specialty: 'reviews' })), before)
})
