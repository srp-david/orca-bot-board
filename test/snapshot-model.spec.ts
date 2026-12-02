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
  assert.deepEqual(snap.signals, [])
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
