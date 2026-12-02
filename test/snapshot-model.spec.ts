// Smaller rules of the Snapshot model that the demo data does not exercise on its own.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BotAvatarMeta } from '../src/avatars.ts'
import { agentKey, build } from '../src/model/snapshot.ts'
import type { Edge } from '../src/protocol.ts'
import { loadRaw } from './snapshot-fixtures.ts'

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

/** The hub demo with every item's last activity moved to `age` before the base time. */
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

/** The hub demo's first listed worker as a bot's work, started `age` ago or at no known time. */
function firstWorker(change: { state?: string; outcome?: string | null; attention?: string[]; age?: number }) {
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
  const well = firstWorker({ age: MINUTE })
  assert.equal(well.signal, undefined)
  assert.equal(firstWorker({ age: MINUTE, attention: ['needs_review'] }).failed, well.failed)
  const told = firstWorker({ age: MINUTE, attention: ['worker_interrupted'] })
  assert.deepEqual([told.state, told.signal?.kind, told.failed], ['working', 'failed-worker', well.failed + 1])
})

test('a worker that failed over 24 hours ago is not counted any more', () => {
  const recent = firstWorker({ state: 'failed', age: 24 * 60 * MINUTE })
  const old = firstWorker({ state: 'failed', age: 24 * 60 * MINUTE + 1 })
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
