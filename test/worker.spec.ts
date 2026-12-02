// #7: src/worker.ts wired over a fake host (OrcaWorkerApi), a fake clock and a Reader that answers
// from the hub demo. Each test drives the worker as Orca would: activate, panel requests, commands,
// events, settings changes, deactivate.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { Layout } from '../src/board/layout.ts'
import { rawInputFromFixture } from '../src/model/demo-input.ts'
import { emptyRelationsState, evidenceFrom, infer, ingest } from '../src/model/relations.ts'
import { build, resolveHandles, type RawInput } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import activate, { deactivate, setWorkerDeps, type RelationsSource } from '../src/worker.ts'
import { createFakeClock, MINUTE, SECOND, type FakeClock } from './schedule-fakes.ts'
import { loadFixture } from './snapshot-fixtures.ts'
import { createFakeOrca, createFixtureReader, type FakeOrca } from './worker-fakes.ts'

const hubFixture = loadFixture('hub')
const T0 = hubFixture.baseTime

type Mounted = { clock: FakeClock; reader: ReturnType<typeof createFixtureReader>; host: FakeOrca }

async function mount(options: { settings?: Record<string, unknown>; delayMs?: number; relations?: RelationsSource } = {}): Promise<Mounted> {
  const clock = createFakeClock(T0)
  const reader = createFixtureReader(clock, hubFixture, { delayMs: options.delayMs })
  setWorkerDeps({
    clock,
    reader: () => reader,
    loadDemo: async () => structuredClone(hubFixture),
    locale: () => 'ko-KR',
    relationsSource: options.relations ?? null,
  })
  const host = createFakeOrca(options.settings)
  await activate(host.orca as never)
  await clock.advance(0)
  return { clock, reader, host }
}

afterEach(async () => {
  await deactivate().catch(() => undefined)
  setWorkerDeps(null)
  setLanguage('ko')
})

const isCode = (code: string) => (err: unknown) => (err as { code?: string }).code === code
const demoSnapshot = (): Snapshot => {
  const raw = rawInputFromFixture(structuredClone(hubFixture))
  const relations = infer(ingest(emptyRelationsState(), evidenceFrom(raw), T0), resolveHandles(raw).botIds, T0)
  return build(raw, relations, T0, null)
}
/** The graph's main hierarchy by bot name. */
const primaryNames = (snapshot: Snapshot) => {
  const name = new Map(snapshot.bots.map((b) => [b.id, b.name]))
  return snapshot.graph.edges.filter((e) => e.primary).map((e) => `${name.get(e.from)}->${name.get(e.to)}`).sort()
}
/** The hub demo's main hierarchy, as its README draws it. */
const HUB_PRIMARY = ['hub->bot-a', 'hub->bot-b', 'hub->bot-c', 'hub->bot-d', 'hub->bot-e']
const dataReads = (m: Mounted) => m.reader.calls.filter((c) => !c.query.kind.startsWith('plugin.'))
/** When each turn started: every turn reads the mail first. */
const turnStarts = (m: Mounted) => m.reader.calls.filter((c) => c.query.kind === 'orchestration.inbox').map((c) => (c.at - T0) / SECOND)

/** Reports the panel visible every 15 s, as a drawn panel does, for `ms`. */
async function visibleFor(m: Mounted, ms: number) {
  for (let left = ms; left > 0; left -= 15 * SECOND) {
    await m.host.request('presence.report', { panelId: 'frame-1' })
    await m.clock.advance(Math.min(15 * SECOND, left))
  }
}

// --- AC-1: demo mode ------------------------------------------------------------------------------

test('AC-1: in demo mode snapshot.get answers the demo Snapshot, unchanged for its rev, and nothing is read', async () => {
  const m = await mount({ settings: { demoData: true } })
  const answer = (await m.host.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
  assert.deepEqual(answer, { rev: 1, snapshot: demoSnapshot() })
  assert.equal(answer.snapshot.score.needsYou, 4, 'the demo has decisions waiting')
  assert.equal(answer.snapshot.graph.structure, 'hub')
  assert.deepEqual(primaryNames(answer.snapshot), HUB_PRIMARY)
  assert.deepEqual(await m.host.request('snapshot.get', { haveRev: 1 }), { rev: 1, unchanged: true })

  await m.host.emit('agent.status.changed', { workspaceId: null, paneKey: 'p', state: 'working', receivedAt: T0 })
  assert.deepEqual(await m.host.request('refresh.now'), { started: false })
  await m.host.command('refresh')
  await m.clock.advance(10 * MINUTE)
  assert.deepEqual(dataReads(m), [])
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: 'off' })
})

// --- AC-2: status bar -----------------------------------------------------------------------------

test('AC-2: the status bar is updated once per change: decisions, language, the CLI failing', async () => {
  const m = await mount({ settings: { demoData: true } })
  const seen = () => m.host.statusUpdates().map((u) => `${u.text}/${u.tone}/${u.tooltip}`)
  assert.deepEqual(seen(), ['결정 4/accent/결정 대기 4건'])

  await m.clock.advance(5 * MINUTE)
  m.host.changeSettings({ staleNeedsYouMinutes: 45 })
  await m.clock.advance(0)
  assert.equal(seen().length, 1, 'nothing it shows changed')

  m.host.changeSettings({ language: 'en' })
  await m.clock.advance(0)
  assert.deepEqual(seen().slice(1), ['Decisions 4/accent/4 decisions waiting'])

  m.reader.failAll(true)
  m.host.changeSettings({ demoData: false })
  await m.clock.advance(5 * MINUTE)
  assert.deepEqual(seen().slice(2), [
    'Bot Board/neutral/0 decisions waiting',
    'Bot Board/warning/0 decisions waiting · cannot read the Orca CLI',
  ])
  for (const update of m.host.statusUpdates()) assert.deepEqual(Object.keys(update).sort(), ['id', 'text', 'tone', 'tooltip'])
})

// --- AC-3: rejected input changes nothing ---------------------------------------------------------

test('AC-3: rejected requests are invalid_params and leave the worker as it was', async () => {
  const m = await mount({ settings: { demoData: true } })
  const before = await m.host.request('snapshot.get')
  const rejected: [string, unknown][] = [
    ['presence.report', { panelId: 'x'.repeat(65) }],
    ['presence.report', JSON.parse('{"panelId":"p1","__proto__":{"x":1}}')],
    ['presence.report', { panelId: 'p1', hold: true }],
    ['snapshot.get', { haveRev: '1' }],
    ['snapshot.get', { haveRev: 1, constructor: 1 }],
    ['refresh.now', { force: true }],
    ['refresh.now', { pad: 'a'.repeat(64 * 1024) }],
  ]
  for (const [name, input] of rejected) {
    await assert.rejects(m.host.request(name, input), isCode('invalid_params'), name)
  }
  assert.deepEqual(await m.host.request('snapshot.get'), before)
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'p2' }), { tier: 'off' })
  await assert.rejects(m.host.request('presence.hold', {}), isCode('unknown_method'), 'presence.hold is not made')
})

// --- AC-4: settings apply without a restart -------------------------------------------------------

test('AC-4: a new backgroundSeconds times the next turn; 0 stops, 1 to 59 count as 60, out of range is 60', async () => {
  const cases: [unknown, number | null][] = [
    [0, null], [1, 60], [59, 60], [60, 60], [90, 90], [600, 600], [601, 60], [-1, 60], [30.5, 60], ['120', 60],
  ]
  for (const [value, expected] of cases) {
    const m = await mount()
    assert.deepEqual(turnStarts(m), [0])
    await m.clock.advance(SECOND)
    m.host.changeSettings({ backgroundSeconds: value })
    await m.clock.advance(700 * SECOND)
    assert.deepEqual(turnStarts(m).slice(0, 2), expected === null ? [0] : [0, expected], `backgroundSeconds ${String(value)}`)
    await deactivate()
  }
})

test('AC-4: a new visibleSeconds times the next visible turn', async () => {
  const m = await mount()
  await visibleFor(m, 45 * SECOND)
  assert.deepEqual(turnStarts(m), [0, 20, 40])
  m.host.changeSettings({ visibleSeconds: 30 })
  await visibleFor(m, 60 * SECOND)
  assert.deepEqual(turnStarts(m), [0, 20, 40, 70, 100])
})

test('AC-4: turning demoData on stops reading and shows the demo; off reads again', async () => {
  const m = await mount()
  await m.clock.advance(2 * MINUTE)
  const readsBefore = dataReads(m).length
  assert.ok(readsBefore > 0)

  m.host.changeSettings({ demoData: true })
  await m.clock.advance(0)
  const demo = (await m.host.request('snapshot.get')) as { snapshot: Snapshot }
  const { rev: _rev, ...demoContent } = demoSnapshot()
  const { rev: shownRev, ...shown } = demo.snapshot
  assert.deepEqual(shown, demoContent)
  await m.clock.advance(10 * MINUTE)
  assert.equal(dataReads(m).length, readsBefore, 'no reads while demo data is on')

  m.host.changeSettings({ demoData: false })
  await m.clock.advance(0)
  const live = (await m.host.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
  assert.ok(live.rev > shownRev)
  assert.notEqual(live.snapshot.builtAt, T0, 'built from what was read, at the clock time')
  await m.clock.advance(MINUTE)
  assert.ok(dataReads(m).length > readsBefore, 'reading again')
})

// --- AC-5: requests and notifications -------------------------------------------------------------

test('AC-5: presence.report answers the tier and the Scheduler follows it', async () => {
  const m = await mount()
  await m.clock.advance(SECOND)
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: 'visible' })
  await m.clock.advance(19 * SECOND)
  assert.deepEqual(turnStarts(m), [0, 20], 'the next turn comes at the visible interval, not 60 s')
  await m.clock.advance(81 * SECOND)
  assert.deepEqual(turnStarts(m), [0, 20, 40, 100], 'hidden again 45 s after the last report')
})

test('AC-5: refresh.now starts once per 30 s and refresh.progress counts up to its total', async () => {
  const m = await mount()
  await m.host.request('presence.report', { panelId: 'frame-1' })
  await m.clock.advance(5 * SECOND)
  assert.deepEqual(await m.host.request('refresh.now', {}), { started: true })
  assert.deepEqual(await m.host.request('refresh.now'), { started: false, retryAfterMs: 30_000 })
  await visibleFor(m, 3 * MINUTE)
  const progress = m.host.postsOf('refresh.progress') as { done: number; total: number }[]
  // mail, bot list, agent status and the items of each of the 6 bots
  assert.equal(progress[0]!.total, 9)
  assert.deepEqual(progress.map((p) => p.done), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.ok(progress.every((p) => p.total === 9))
})

test('AC-5: snapshot.changed is posted when the rev moves, never for the same rev', async () => {
  const m = await mount()
  await visibleFor(m, 15 * MINUTE) // long enough to read every piece of data once
  const revs = (m.host.postsOf('snapshot.changed') as { rev: number }[]).map((p) => p.rev)
  assert.ok(revs.length > 1)
  assert.deepEqual(revs, revs.map((_, i) => i + 2), 'one post per new rev, in order')
  const latest = (await m.host.request('snapshot.get')) as { rev: number }
  assert.equal(latest.rev, revs.at(-1))

  // The same data read again: no new rev, so no post
  const readsBefore = dataReads(m).length
  await visibleFor(m, 3 * MINUTE)
  assert.ok(dataReads(m).length > readsBefore)
  assert.equal(m.host.postsOf('snapshot.changed').length, revs.length)
})

// --- AC-6: reads → RawInput → Snapshot, and the plan ---------------------------------------------

test('AC-6: what the Scheduler reads becomes the Snapshot the demo data would give', async () => {
  const m = await mount()
  await visibleFor(m, 15 * MINUTE)
  const { snapshot } = (await m.host.request('snapshot.get')) as { snapshot: Snapshot }
  const demo = demoSnapshot()
  assert.deepEqual(snapshot.bots, demo.bots)
  assert.deepEqual(snapshot.score, demo.score)
  assert.deepEqual(snapshot.flows, demo.flows)
  assert.deepEqual(snapshot.agents, demo.agents)
  assert.deepEqual(snapshot.automations, demo.automations)
  assert.deepEqual(snapshot.items.map((i) => i.uid), demo.items.map((i) => i.uid))
})

test('AC-6: the Scheduler plans from the Snapshot: every bot, and an event brings worktree ps forward', async () => {
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const itemBots = new Set(m.reader.calls.flatMap((c) => (c.query.kind === 'bot.item.list' ? [c.query.bot] : [])))
  assert.deepEqual([...itemBots].sort(), demoSnapshot().bots.map((b) => b.id).sort())

  // Right after a turn that read worktree ps, an event: the very next turn reads it again, well
  // before its 60 s are up
  const at = (kind: string) => m.reader.calls.filter((c) => c.query.kind === kind).map((c) => c.at)
  while (at('worktree.ps').at(-1) !== at('orchestration.inbox').at(-1)) await visibleFor(m, 5 * SECOND)
  const before = at('worktree.ps').at(-1)!
  await m.host.emit('workspace.created', { workspaceId: 'w', kind: 'worktree', path: '/demo/ws-1', branch: 'b' })
  await visibleFor(m, 30 * SECOND)
  const nextTurn = at('orchestration.inbox').find((t) => t > before)!
  assert.ok(nextTurn - before < 60 * SECOND)
  assert.ok(at('worktree.ps').includes(nextTurn), 'worktree ps in the next turn')
})

test('AC-6: the first layout edit starts from the inferred main hierarchy', async () => {
  const m = await mount({ settings: { demoData: true } })
  const { snapshot } = (await m.host.request('snapshot.get')) as { snapshot: Snapshot }
  const idOf = (name: string) => snapshot.bots.find((b) => b.name === name)!.id
  const { layout } = (await m.host.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'Ops' } })) as { layout: Layout }
  const parents = Object.fromEntries(snapshot.bots.map((b) => [b.name, layout.bots[b.id]!.parent]))
  const hub = idOf('hub')
  assert.deepEqual(parents, { hub: null, 'bot-a': hub, 'bot-b': hub, 'bot-c': hub, 'bot-d': hub, 'bot-e': hub })
})

// --- AC-7: togglePanel ----------------------------------------------------------------------------

test('AC-7: togglePanel opens its own panel while hidden and closes the right sidebar while visible', async () => {
  const m = await mount({ settings: { demoData: true } })
  await m.host.command('togglePanel')
  assert.deepEqual(m.reader.calls.map((c) => c.query), [{ kind: 'plugin.list' }, { kind: 'plugin.open', key: 'local.bot-board' }])
  assert.deepEqual(m.host.calls.filter((c) => c.method === 'commands.run'), [])

  await m.host.request('presence.report', { panelId: 'frame-1' })
  await m.host.command('togglePanel')
  assert.deepEqual(m.host.calls.filter((c) => c.method === 'commands.run'), [
    { method: 'commands.run', params: { action: 'sidebar.right.toggle' } },
  ])
  assert.equal(m.reader.calls.length, 2, 'closing reads nothing')

  // 45 s without a report: hidden again, so it opens (the key is known now)
  await m.clock.advance(46 * SECOND)
  await m.host.command('togglePanel')
  assert.deepEqual(m.reader.calls.at(-1)!.query, { kind: 'plugin.open', key: 'local.bot-board' })
  const methods = new Set(m.host.calls.map((c) => c.method))
  assert.deepEqual([...methods].sort(), ['commands.run', 'settings.get', 'statusBar.update'])
})

test('AC-7: the refresh command refreshes as refresh.now does', async () => {
  const m = await mount()
  await m.clock.advance(5 * SECOND)
  await m.host.command('refresh')
  assert.deepEqual(m.host.postsOf('refresh.progress')[0], { done: 0, total: 9 })
  assert.deepEqual(await m.host.request('refresh.now'), { started: false, retryAfterMs: 30_000 })
})

// --- AC-8: deactivate -----------------------------------------------------------------------------

test('AC-8: deactivate waits for the read going on, stops every timer, saves, then lets go of everything', async () => {
  const order: string[] = []
  const relations: RelationsSource = {
    update: (raw: RawInput) => void order.push(`update:${raw.bots?.data != null && raw.chats != null}`),
    current: () => null,
    flush: async () => void order.push('flush'),
  }
  const m = await mount({ delayMs: 2 * SECOND, relations })
  await m.host.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'Ops' } })
  await visibleFor(m, 3 * MINUTE)
  assert.ok(order.length > 0 && order.every((o) => o === 'update:true'), 'relations start once bots and chats were read')

  await m.host.request('refresh.now')
  await m.clock.advance(SECOND)
  assert.equal(m.reader.inFlight(), 1, 'a read is going on')
  let done = false
  const stopping = deactivate().then(() => (done = true))
  await assert.rejects(m.host.request('snapshot.get'), isCode('unavailable'))
  await m.clock.advance(0)
  assert.equal(done, false, 'deactivate waits for the read')
  order.push('read still going')
  await m.clock.advance(SECOND)
  await stopping
  assert.equal(m.reader.inFlight(), 0)
  assert.equal(order.at(-1), 'flush', 'relations are saved last')
  assert.equal(m.clock.pending(), 0, 'no timer left')
  assert.equal(m.host.registered(), 0, 'no handler, command or subscription left')
  assert.equal((m.host.storage.get('layout.v1') as { rev: number }).rev, 1, 'the layout was saved')

  const calls = m.host.calls.length
  const reads = m.reader.calls.length
  const posts = m.host.posts.length
  m.host.changeSettings({ visibleSeconds: 30 })
  await m.host.emit('agent.status.changed', { workspaceId: null, paneKey: 'p', state: 'working', receivedAt: T0 })
  await m.clock.advance(10 * MINUTE)
  assert.deepEqual([m.host.calls.length, m.reader.calls.length, m.host.posts.length], [calls, reads, posts], 'nothing after deactivate')

  // A new activation starts clean
  const again = await mount({ settings: { demoData: true } })
  assert.deepEqual(await again.host.request('snapshot.get', { haveRev: 1 }), { rev: 1, unchanged: true })
  assert.equal(((await again.host.request('layout.get')) as { rev: number }).rev, 0)
})
