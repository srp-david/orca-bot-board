import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from '../src/model/snapshot.ts'
import type { HistoryEvent, ItemHistoryAnswer, Snapshot } from '../src/protocol.ts'
import {
  handleAvatarGet,
  handleItemHistory,
  handleNavigate,
  handlePresenceReport,
  handleRefreshNow,
  handleSnapshotGet,
  MAX_INPUT_BYTES,
  toJson,
} from '../src/requests.ts'
import type { RefreshOutcome } from '../src/schedule/scheduler.ts'
import { loadRaw } from './snapshot-fixtures.ts'

const isInvalidParams = (err: unknown) => (err as { code?: string }).code === 'invalid_params'

const hub = (): Snapshot => {
  const { raw, baseTime } = loadRaw('hub')
  return build(raw, null, baseTime, null)
}

const reserved = ['{"__proto__":{"x":1}}', '{"constructor":1}', '{"prototype":1}'].map((t) => JSON.parse(t) as unknown)
const huge = 'a'.repeat(MAX_INPUT_BYTES + 1)

test('presence.report takes { panelId } of 1 to 64 letters, digits, _ or -, and answers the tier', () => {
  const reported: string[] = []
  const deps = { report: (id: string) => reported.push(id), tier: () => 'visible' as const }
  assert.deepEqual(handlePresenceReport({ panelId: 'p-1_A' }, deps), { tier: 'visible' })
  assert.deepEqual(handlePresenceReport({ panelId: 'x'.repeat(64) }, deps), { tier: 'visible' })
  assert.deepEqual(reported, ['p-1_A', 'x'.repeat(64)])

  const rejected: unknown[] = [
    undefined, null, 'p1', 7, [], {}, { panelId: '' }, { panelId: 'x'.repeat(65) }, { panelId: 'a b' },
    { panelId: 'a/b' }, { panelId: 'é' }, { panelId: 12 }, { panelId: null }, { panelId: 'p1', extra: 1 },
    { panelId: 'p1', hold: true }, { panelId: huge }, ...reserved,
    ...reserved.map((r) => ({ ...(r as object), panelId: 'p1' })),
    JSON.parse('{"panelId":"p1","__proto__":{"x":1}}'),
  ]
  for (const input of rejected) {
    assert.throws(() => handlePresenceReport(input, deps), isInvalidParams, JSON.stringify(input))
  }
  assert.equal(reported.length, 2, 'a rejected report reaches nobody')
})

test('snapshot.get answers the snapshot, or unchanged when haveRev is the current rev', () => {
  const snap = hub()
  const deps = { current: () => snap }
  assert.deepEqual(handleSnapshotGet(undefined, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({}, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({ haveRev: snap.rev + 1 }, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({ haveRev: 0 }, deps), { rev: snap.rev, snapshot: snap })
  assert.deepEqual(handleSnapshotGet({ haveRev: snap.rev }, deps), { rev: snap.rev, unchanged: true })
})

test('snapshot.get takes only { haveRev?: whole number >= 0 }', () => {
  const deps = { current: hub }
  const rejected: unknown[] = [
    null, 1, 'x', [], { haveRev: -1 }, { haveRev: 1.5 }, { haveRev: '1' }, { haveRev: null },
    { haveRev: Number.NaN }, { haveRev: Infinity }, { haveRev: 2 ** 60 }, { haveRev: 1, extra: 1 },
    { rev: 1 }, { haveRev: 1, pad: huge }, ...reserved,
  ]
  for (const input of rejected) {
    assert.throws(() => handleSnapshotGet(input, deps), isInvalidParams, JSON.stringify(input))
  }
})

test('refresh.now takes nothing or {}, and answers the outcome without undefined', () => {
  const outcomes: RefreshOutcome[] = [{ started: true }, { started: false, retryAfterMs: 1200 }, { started: false }]
  let next = 0
  let asked = 0
  const deps = {
    refreshNow: () => {
      asked++
      return outcomes[next++]!
    },
  }
  assert.deepEqual(handleRefreshNow(undefined, deps), { started: true })
  assert.deepEqual(handleRefreshNow({}, deps), { started: false, retryAfterMs: 1200 })
  assert.deepEqual(handleRefreshNow(undefined, deps), { started: false })
  for (const input of [null, 1, 'x', [], { force: true }, { pad: huge }, ...reserved]) {
    assert.throws(() => handleRefreshNow(input, deps), isInvalidParams, JSON.stringify(input))
  }
  assert.equal(asked, 3, 'a rejected refresh starts nothing')
})

test('an outcome with undefined fields loses them on the way out', () => {
  const answer = handleRefreshNow(undefined, { refreshNow: () => ({ started: false, retryAfterMs: undefined }) })
  assert.deepEqual(Object.keys(answer), ['started'])
  assert.deepEqual(toJson({ a: undefined, b: [undefined, 1], c: { d: undefined } }), { b: [null, 1], c: {} })
})

const BOT = '00000000-0000-4000-8000-000000000001'

test('navigate takes only a bot by its UUID or an agent by its key, and answers how', async () => {
  const asked: unknown[] = []
  const answers = ['workspace', 'terminal', 'none'] as const
  const deps = {
    go: async (target: unknown) => {
      asked.push(target)
      return { how: answers[asked.length - 1]!, left: undefined, path: '/demo/hub' }
    },
  }
  assert.deepEqual(await handleNavigate({ target: { kind: 'bot', botId: BOT } }, deps), { how: 'workspace' })
  assert.deepEqual(await handleNavigate({ target: { kind: 'agent', key: 'ag-0123abcd' } }, deps), { how: 'terminal' })
  assert.deepEqual(await handleNavigate({ target: { kind: 'agent', key: 'x'.repeat(64) } }, deps), { how: 'none' })
  assert.deepEqual(asked, [
    { kind: 'bot', botId: BOT },
    { kind: 'agent', key: 'ag-0123abcd' },
    { kind: 'agent', key: 'x'.repeat(64) },
  ])
})

test('navigate refuses paths, workspace and terminal ids, other keys, wrong types and lengths before going anywhere', async () => {
  let went = 0
  const deps = {
    go: async () => {
      went++
      return { how: 'workspace' as const }
    },
  }
  const bot = { kind: 'bot', botId: BOT }
  const agent = { kind: 'agent', key: 'ag-0123abcd' }
  const badTargets: unknown[] = [
    undefined, null, 'bot', 7, [], [bot], {}, new Map([['kind', 'bot']]), Object.create(bot),
    { kind: 'bot' }, { botId: BOT }, { kind: 'bot', botId: 1 }, { kind: 'bot', botId: null }, { kind: 'bot', botId: 'hub' },
    { kind: 'bot', botId: '' }, { kind: 'bot', botId: `${BOT}0` }, { kind: 'bot', botId: ` ${BOT}` }, { kind: 'bot', botId: `${BOT}\n` },
    { kind: 'bot', key: 'ag-0123abcd' }, { ...bot, key: 'ag-0123abcd' }, { kind: 'agent' }, { key: 'ag-0123abcd' },
    { kind: 'agent', key: '' }, { kind: 'agent', key: 'x'.repeat(65) }, { kind: 'agent', key: 5 }, { kind: 'agent', key: 'a b' },
    { kind: 'agent', key: '/demo/hub' }, { kind: 'agent', key: 'ag:1' }, { kind: 'agent', key: 'ag-1\n' }, { kind: 'agent', key: ['ag-1'] },
    { kind: 'agent', botId: BOT }, { ...agent, botId: BOT }, { kind: 'worker', key: 'wk-1' }, { kind: 'BOT', botId: BOT }, { kind: ['bot'], botId: BOT },
    { kind: 'workspace', workspaceId: 'w' }, { kind: 'terminal', terminalId: 't' }, { kind: 'path', path: '/demo/hub' },
    ...[bot, agent].flatMap((target) => [
      { ...target, path: '/demo/hub' }, { ...target, workspaceId: 'w' }, { ...target, terminalId: 't' }, { ...target, [Symbol('x')]: 1 },
      ...['__proto__', 'constructor', 'prototype'].map((key) => JSON.parse(`{"${key}":{"x":1},${JSON.stringify(target).slice(1)}`)),
    ]),
    { kind: 'agent', key: 'ag-1', pad: huge }, { kind: 'bot', botId: huge }, { kind: 'agent', key: huge },
  ]
  const rejected: unknown[] = [
    undefined, null, 1, 'x', [], {}, bot, { target: bot, path: '/demo/hub' }, { target: bot, workspaceId: 'w' }, { target: agent, terminalId: 't' },
    { target: bot, pad: huge }, { target: bot, [Symbol('x')]: 1 }, ...reserved, ...reserved.map((r) => ({ ...(r as object), target: bot, x: 1 })),
    JSON.parse(`{"target":${JSON.stringify(bot)},"__proto__":{"x":1}}`),
    ...badTargets.map((target) => ({ target })),
  ]
  for (const input of rejected) {
    await assert.rejects(handleNavigate(input, deps), isInvalidParams, JSON.stringify(input)?.slice(0, 200))
  }
  assert.equal(went, 0)
})

const UPLOAD_KEY = `upload:${BOT}:v1`
const numbered = (count: number) => Array.from({ length: count }, (_, i) => `mascot:A${i}`)

test('avatar.get takes up to 8 mascot or upload keys and answers each with a data URI or null', async () => {
  const asked: (readonly string[])[] = []
  const deps = {
    get: async (keys: readonly string[]) => {
      asked.push(keys)
      return Object.fromEntries(keys.map((key) => [key, key === UPLOAD_KEY ? null : `data:${key}`]))
    },
  }
  assert.deepEqual(await handleAvatarGet({ keys: ['mascot:A1', UPLOAD_KEY] }, deps), { avatars: { 'mascot:A1': 'data:mascot:A1', [UPLOAD_KEY]: null } })
  assert.deepEqual(await handleAvatarGet({ keys: [] }, deps), { avatars: {} })
  const eight = await handleAvatarGet({ keys: numbered(8) }, deps)
  assert.deepEqual(Object.keys(eight.avatars), numbered(8))
  assert.deepEqual(asked, [['mascot:A1', UPLOAD_KEY], [], numbered(8)])
})

test('avatar.get refuses other inputs, more than 8 keys and keys of any other shape before reading anything', async () => {
  let reads = 0
  const deps = {
    get: async () => {
      reads++
      return {}
    },
  }
  const badKeys: unknown[] = [
    '', 'A1', 'mascot:', 'mascot:a1', 'mascot:A', 'mascot:A12', 'mascot:AA', 'mascot:../A1', 'mascot:A1\n', ' mascot:A1', 'MASCOT:A1',
    'upload:v1', `upload:${BOT}`, `upload:${BOT}:`, `upload:${BOT}:a/b`, `upload:${BOT}:..`, `upload:${BOT}:a.png`, `upload:${BOT}:v1\n`,
    `upload:${BOT}:${'x'.repeat(65)}`, `upload:${BOT}:v1:v2`, 'upload:hub:v1', `upload:${BOT}0:v1`, 'upload:../../x:v1',
    '/demo/hub/avatar.png', 'D:\\demo\\hub\\avatar.png', '../avatar.png', '__proto__', 'data:image/png;base64,AAAA', 'https://example.com/a.png',
    1, null, undefined, {}, ['mascot:A1'], new String('mascot:A1'),
  ]
  const rejected: unknown[] = [
    undefined, null, 1, 'mascot:A1', [], ['mascot:A1'], {}, { key: 'mascot:A1' }, { keys: undefined }, { keys: null }, { keys: 'mascot:A1' },
    { keys: { 0: 'mascot:A1', length: 1 } }, { keys: new Set(['mascot:A1']) }, { keys: numbered(9) }, { keys: Array(9).fill('mascot:A1') }, { keys: Array(1) },
    { keys: ['mascot:A1'], path: '/demo' }, { keys: ['mascot:A1'], [Symbol('x')]: 1 }, { keys: [], pad: huge }, { keys: [huge] },
    ...reserved, ...reserved.map((r) => ({ ...(r as object), keys: [], x: 1 })), JSON.parse('{"keys":[],"__proto__":{"x":1}}'),
    ...badKeys.map((key) => ({ keys: [key] })), ...badKeys.map((key) => ({ keys: ['mascot:A1', key] })),
  ]
  for (const input of rejected) await assert.rejects(handleAvatarGet(input, deps), isInvalidParams, JSON.stringify(input)?.slice(0, 200))
  assert.equal(reads, 0)
})

test('avatar.get fits its answer in 1 MiB: what can never fit is null, what does not fit this time is left out', async () => {
  const MIB = 1_048_576
  const AROUND_FIRST = '{"avatars":{"mascot:A0":""}}'.length
  const AROUND_NEXT = ',"mascot:A1":""'.length
  const answerOf = async (pictures: Record<string, string | null>) => {
    const keys = Object.keys(pictures)
    const { avatars } = await handleAvatarGet({ keys }, { get: async () => pictures })
    assert.ok(Buffer.byteLength(JSON.stringify({ avatars })) <= MIB)
    return avatars
  }
  const largest = 'x'.repeat(MIB - AROUND_FIRST)
  assert.equal((await answerOf({ 'mascot:A0': largest }))['mascot:A0'], largest)
  assert.equal((await answerOf({ 'mascot:A0': `${largest}x` }))['mascot:A0'], null)
  const two = await answerOf({ 'mascot:A0': `${largest}x`, 'mascot:A1': 'small' })
  assert.deepEqual(two, { 'mascot:A0': null, 'mascot:A1': 'small' })

  const half = 'x'.repeat(MIB / 2)
  assert.deepEqual(Object.keys(await answerOf({ 'mascot:A0': half, 'mascot:A1': half, 'mascot:A2': null })), ['mascot:A0'])
  assert.deepEqual(Object.keys(await answerOf({ 'mascot:A0': largest, 'mascot:A1': 'small' })), ['mascot:A0'], 'the first key is always answered')
  const rest = 'y'.repeat(MIB - AROUND_FIRST - half.length - AROUND_NEXT)
  assert.deepEqual(Object.keys(await answerOf({ 'mascot:A0': half, 'mascot:A1': rest })), ['mascot:A0', 'mascot:A1'])
  assert.deepEqual(Object.keys(await answerOf({ 'mascot:A0': half, 'mascot:A1': `${rest}y` })), ['mascot:A0'])
})

test('item.history takes a bot id and an item number, and answers what it gets', async () => {
  const asked: unknown[] = []
  const answer: ItemHistoryAnswer = { events: [{ id: 'ev-1', at: 1, kind: 'made', actor: 'hub', text: '' }], more: true, questionText: 'all of it' }
  const deps = {
    history: async (botId: string, number: number) => {
      asked.push([botId, number])
      return answer
    },
  }
  assert.deepEqual(await handleItemHistory({ botId: BOT, number: 1 }, deps), answer)
  assert.deepEqual(await handleItemHistory({ botId: BOT, number: 999_999_999 }, deps), answer)
  assert.deepEqual(asked, [[BOT, 1], [BOT, 999_999_999]])
})

test('item.history refuses any other input before reading anything', async () => {
  let reads = 0
  const deps = {
    history: async () => {
      reads++
      return { events: [], more: false }
    },
  }
  const badNumbers: unknown[] = [0, -1, 1.5, 1_000_000_000, NaN, Infinity, 2 ** 53, '1', null, undefined, true, [1], new Number(1)]
  const badBots: unknown[] = ['', 'hub', `${BOT}0`, `${BOT}\n`, ` ${BOT}`, '../hub', '/demo/hub', 1, null, undefined, [BOT], huge]
  const rejected: unknown[] = [
    undefined, null, 1, BOT, [], [BOT, 1], {}, { botId: BOT }, { number: 1 },
    { botId: BOT, number: 1, cursor: 'c' }, { botId: BOT, number: 1, pad: huge }, { botId: BOT, number: 1, [Symbol('x')]: 1 },
    Object.assign(Object.create({ inherited: 1 }), { botId: BOT, number: 1 }),
    ...reserved, JSON.parse(`{"botId":"${BOT}","number":1,"__proto__":{"x":1}}`),
    ...badNumbers.map((number) => ({ botId: BOT, number })), ...badBots.map((botId) => ({ botId, number: 1 })),
  ]
  for (const input of rejected) await assert.rejects(handleItemHistory(input, deps), isInvalidParams, JSON.stringify(input)?.slice(0, 200))
  assert.equal(reads, 0)
})

test('item.history fits its answer in 1 MiB: the oldest events are left out, and it says there is more', async () => {
  const MIB = 1_048_576
  const event = (at: number, text: string): HistoryEvent => ({ id: `ev-${at}`, at, kind: 'comment', actor: 'user', text })
  const answerOf = async (given: ItemHistoryAnswer) => {
    const answer = await handleItemHistory({ botId: BOT, number: 1 }, { history: async () => given })
    assert.ok(Buffer.byteLength(JSON.stringify(answer)) <= MIB)
    return answer
  }
  const control = '\u0001'.repeat(4000)
  const events = Array.from({ length: 50 }, (_, i) => event(i, control))
  const cut = await answerOf({ events, more: false, questionText: control })
  assert.equal(cut.more, true)
  assert.equal(cut.questionText, control)
  assert.ok(cut.events.length > 40 && cut.events.length < 50, String(cut.events.length))
  assert.deepEqual(cut.events, events.slice(-cut.events.length))

  const around = Buffer.byteLength(JSON.stringify({ events: [event(1, ''), event(2, '')], more: false }))
  const exact = { events: [event(1, ''), event(2, 'x'.repeat(MIB - around))], more: false }
  assert.deepEqual(await answerOf(exact), exact)
  const over = { events: [event(1, 'y'), exact.events[1]!], more: false }
  assert.deepEqual(await answerOf(over), { events: [over.events[1]], more: true })
})

test('item.history never answers more than 1 MiB: what is said of the question is left out whole when it does not fit', async () => {
  const MIB = 1_048_576
  const event: HistoryEvent = { id: 'ev-1', at: 1, kind: 'comment', actor: 'user', text: '' }
  const answerOf = async (given: ItemHistoryAnswer) => {
    const answer = await handleItemHistory({ botId: BOT, number: 1 }, { history: async () => given })
    assert.ok(Buffer.byteLength(JSON.stringify(answer)) <= MIB)
    return answer
  }
  const metadata: Partial<ItemHistoryAnswer>[] = [
    { questionEventId: 'x'.repeat(MIB), questionText: 'q', questionTruncated: true },
    { questionEventId: '가'.repeat(MIB / 2) },
    { questionEventId: 'ev-1', questionText: 'x'.repeat(MIB) },
    { questionEventId: 'ev-1', questionText: '\u0001'.repeat(MIB / 2), questionTruncated: true },
  ]
  for (const given of metadata) {
    assert.deepEqual(await answerOf({ events: [], more: false, ...given }), { events: [], more: false })
    assert.deepEqual(await answerOf({ events: [], more: true, ...given }), { events: [], more: true })
    assert.deepEqual(await answerOf({ events: [event], more: false, ...given }), { events: [], more: true })
  }

  const around = Buffer.byteLength(JSON.stringify({ events: [], more: false, questionEventId: '' }))
  const exact = { events: [], more: false, questionEventId: 'x'.repeat(MIB - around) }
  assert.deepEqual(await answerOf(exact), exact)
  assert.deepEqual(await answerOf({ ...exact, questionEventId: `${exact.questionEventId}x` }), { events: [], more: false })
})

test('what item.history throws is passed on', async () => {
  const unavailable = Object.assign(new Error('unavailable'), { code: 'unavailable' })
  await assert.rejects(handleItemHistory({ botId: BOT, number: 1 }, { history: () => Promise.reject(unavailable) }), unavailable)
})
