import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { Layout } from '../src/board/layout.ts'
import { rawInputFromFixture, type DemoFixture } from '../src/model/demo-input.ts'
import { emptyRelationsState, evidenceFrom, infer, ingest } from '../src/model/relations.ts'
import { agentKey, build, resolveHandles, type RawInput, type Relations } from '../src/model/snapshot.ts'
import type { ItemHistoryAnswer, Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import activate, { deactivate, setWorkerDeps, type RelationsSource } from '../src/worker.ts'
import { createFakeClock, MINUTE, SECOND, type FakeClock } from './schedule-fakes.ts'
import { loadFixture } from './snapshot-fixtures.ts'
import { createFakeAvatars, createFakeOrca, createFixtureReader, workspaceList, worktreesOf, type FakeAvatars, type FakeOrca, type Fixture } from './worker-fakes.ts'

const hubFixture = loadFixture('hub')
const T0 = hubFixture.baseTime

type Mounted = { clock: FakeClock; reader: ReturnType<typeof createFixtureReader>; host: FakeOrca }

type MountOptions = {
  settings?: Record<string, unknown>
  delayMs?: number
  fixture?: Fixture
  relations?: RelationsSource | 'store'
  avatars?: FakeAvatars
  loadDemo?: () => Promise<DemoFixture>
  prepare?: (host: FakeOrca) => void
}

let lastClock: FakeClock | undefined
/** Lets go of whatever a test still holds, so a failed one does not keep deactivate waiting. */
let letGo: (() => void) | undefined

async function mount(options: MountOptions = {}): Promise<Mounted> {
  const clock = (lastClock = createFakeClock(T0))
  const reader = createFixtureReader(clock, options.fixture ?? hubFixture, { delayMs: options.delayMs })
  setWorkerDeps({
    clock,
    reader: () => reader,
    loadDemo: options.loadDemo ?? (async () => structuredClone(hubFixture)),
    locale: () => 'ko-KR',
    platform: 'linux',
    avatars: () => options.avatars ?? createFakeAvatars(),
    relationsSource: options.relations === 'store' ? undefined : (options.relations ?? null),
  })
  const host = createFakeOrca(options.settings)
  host.answers['workspace.list'] = workspaceList(worktreesOf(options.fixture ?? hubFixture).map((w) => w.path))
  options.prepare?.(host)
  await activate(host.orca as never)
  await clock.advance(0)
  return { clock, reader, host }
}

afterEach(async () => {
  // A test that failed mid-read leaves one waiting on its clock: let it finish, or deactivate never does.
  const stopping = deactivate().catch(() => undefined)
  letGo?.()
  letGo = undefined
  await lastClock?.advance(MINUTE)
  await stopping
  setWorkerDeps(null)
  setLanguage('ko')
})

const isCode = (code: string) => (err: unknown) => (err as { code?: string }).code === code
const demoSnapshot = (): Snapshot => {
  const raw = rawInputFromFixture(structuredClone(hubFixture))
  const relations = infer(ingest(emptyRelationsState(), evidenceFrom(raw), T0), resolveHandles(raw).botIds, T0)
  return build(raw, relations, T0, null)
}
const snapshotOf = async (m: Mounted) => ((await m.host.request('snapshot.get')) as { snapshot: Snapshot }).snapshot
const fakeRelations = (parts: Partial<RelationsSource>): RelationsSource => ({
  update: async () => undefined,
  current: () => ({ relations: null }),
  flush: async () => undefined,
  dispose: () => undefined,
  ...parts,
})
const primaryNames = (snapshot: Snapshot) => {
  const name = new Map(snapshot.bots.map((b) => [b.id, b.name]))
  return snapshot.graph.edges.filter((e) => e.primary).map((e) => `${name.get(e.from)}->${name.get(e.to)}`).sort()
}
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
    ['navigate', undefined],
    ['navigate', { target: { kind: 'bot', botId: 'hub' } }],
    ['navigate', { target: { kind: 'agent', key: 'ag-1', path: '/demo/hub' } }],
    ['navigate', JSON.parse('{"target":{"kind":"agent","key":"ag-1","__proto__":{"x":1}}}')],
    ['layout.get', { unused: 1 }],
    ['layout.get', JSON.parse('{"__proto__":{"x":1}}')],
    ['layout.get', { constructor: 1 }],
    ['layout.get', { pad: 'a'.repeat(64 * 1024) }],
    ...[null, 0, '', [], new Map()].map((input): [string, unknown] => ['layout.get', input]),
  ]
  const storageReads: string[] = []
  const storageGet = m.host.orca.storage.get
  m.host.orca.storage.get = (key) => {
    storageReads.push(key)
    return storageGet(key)
  }
  for (const [name, input] of rejected) {
    await assert.rejects(m.host.request(name, input), isCode('invalid_params'), name)
  }
  assert.deepEqual(storageReads, [], 'rejected before the stored layout is read')
  assert.equal(((await m.host.request('layout.get')) as Layout).rev, 0)
  assert.deepEqual(await m.host.request('layout.get', {}), await m.host.request('layout.get'))
  assert.deepEqual(await m.host.request('snapshot.get'), before)
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'p2' }), { tier: 'off' })
  await assert.rejects(m.host.request('presence.hold', {}), isCode('unknown_method'), 'presence.hold is not made')
})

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

function failingSettings(failing = true) {
  const state = { failing, askedAtSeconds: [] as number[] }
  const prepare = (host: FakeOrca) => {
    const get = host.orca.settings.get
    host.orca.settings.get = async (key) => {
      state.askedAtSeconds.push((lastClock!.now() - T0) / SECOND)
      if (state.failing) throw new Error('settings offline')
      return await get(key)
    }
  }
  return { state, prepare }
}

test('AC-1, AC-4: nothing is read until the settings were read once; then they are followed', async () => {
  for (const demoData of [true, false]) {
    const { state, prepare } = failingSettings()
    const m = await mount({ settings: { demoData, language: 'en' }, prepare })
    assert.equal(m.host.logs.filter((l) => l.includes('settings')).length, 1)
    assert.ok(m.host.logs.every((l) => !l.includes('settings offline')), 'the failure text stays out of the log')
    state.failing = false
    await m.clock.advance(4 * SECOND)
    assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: 'off' })
    assert.deepEqual(await m.host.request('refresh.now'), { started: false })
    await m.host.command('refresh')
    await m.host.emit('workspace.created', {})
    assert.deepEqual((await snapshotOf(m)).bots, [])
    assert.deepEqual([dataReads(m), state.askedAtSeconds], [[], [0]])

    await m.clock.advance(SECOND)
    assert.deepEqual(state.askedAtSeconds, [0, 5])
    assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: demoData ? 'off' : 'visible' })
    if (demoData) {
      const { rev: _rev, ...demo } = demoSnapshot()
      const { rev: _shownRev, ...shown } = await snapshotOf(m)
      assert.deepEqual(shown, demo)
    }
    await m.clock.advance(3 * MINUTE)
    if (demoData) assert.deepEqual(dataReads(m), [])
    else assert.equal(turnStarts(m)[0], 5)
    assert.equal(m.host.statusUpdates().at(-1)!.text, 'Decisions 4', 'in the language set')
    assert.deepEqual(state.askedAtSeconds, [0, 5], 'read once, they are not asked for again')
    await deactivate()
  }
})

test('AC-4: settings that cannot be read are asked for again after 5, 10, 20, 40 and then every 60 seconds', async () => {
  const { state, prepare } = failingSettings()
  const m = await mount({ prepare })
  await m.clock.advance(200 * SECOND)
  assert.deepEqual(state.askedAtSeconds, [0, 5, 15, 35, 75, 135, 195])
  assert.deepEqual(dataReads(m), [])
  state.failing = false
  await m.clock.advance(60 * SECOND)
  assert.equal(turnStarts(m)[0], 255)
})

test('AC-4: while the settings are unread, a change asks for them at once', async () => {
  const { state, prepare } = failingSettings()
  const m = await mount({ prepare })
  await m.clock.advance(SECOND)
  m.host.changeSettings({ visibleSeconds: 30 })
  await m.clock.advance(SECOND)
  assert.deepEqual(state.askedAtSeconds, [0, 1])
  state.failing = false
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(5 * MINUTE)
  assert.deepEqual(state.askedAtSeconds, [0, 1, 2], 'no retry is left')
  assert.equal((await snapshotOf(m)).bots.length, 6)
  assert.deepEqual(dataReads(m), [])
})

test('AC-4: an answer that is not an object leaves the settings unread', async () => {
  let answer: unknown = null
  const m = await mount({ prepare: (host) => (host.orca.settings.get = async () => answer as never) })
  await m.clock.advance(SECOND)
  assert.deepEqual([dataReads(m), await m.host.request('presence.report', { panelId: 'frame-1' })], [[], { tier: 'off' }])
  answer = { demoData: false }
  await m.clock.advance(4 * SECOND)
  assert.equal(turnStarts(m)[0], 5)
})

test('AC-4: settings that cannot be read again keep the ones in use', async () => {
  const { state, prepare } = failingSettings(false)
  const m = await mount({ settings: { visibleSeconds: 30 }, prepare })
  state.failing = true
  m.host.changeSettings({ visibleSeconds: 60 })
  await visibleFor(m, MINUTE)
  assert.deepEqual(turnStarts(m).slice(0, 3), [0, 30, 60])
  assert.deepEqual(state.askedAtSeconds, [0, 0])
})

test('AC-8: deactivate while the settings are unread leaves no timer and asks nothing more', async () => {
  const { state, prepare } = failingSettings()
  const m = await mount({ prepare })
  await deactivate()
  assert.deepEqual([m.clock.pending(), m.host.registered()], [0, 0])
  await m.clock.advance(5 * MINUTE)
  assert.deepEqual(state.askedAtSeconds, [0])
})

function heldSettings(holding = true) {
  const state = { holding, held: [] as (() => void)[], host: undefined as FakeOrca | undefined }
  const prepare = (host: FakeOrca) => {
    state.host = host
    const get = host.orca.settings.get
    host.orca.settings.get = async (key) => {
      const answer = await get(key)
      if (state.holding) await new Promise<void>((resolve) => state.held.push(resolve))
      return answer
    }
  }
  letGo = () => {
    state.holding = false
    state.held.splice(0).forEach((open) => open())
  }
  return { state, prepare }
}

test('AC-4: a change while the first settings are on their way wins over them', async () => {
  const { state, prepare } = heldSettings()
  const mounting = mount({ prepare })
  await lastClock!.advance(SECOND)
  state.host!.changeSettings({ demoData: true })
  letGo!()
  const m = await mounting
  await m.clock.advance(MINUTE)
  assert.deepEqual(dataReads(m), [])
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: 'off' })
  assert.deepEqual(await m.host.request('snapshot.get'), { rev: 1, snapshot: demoSnapshot() })
})

test('AC-4: first settings a change made old are not used, though the read after them fails', async () => {
  const { state, prepare } = heldSettings()
  let failing = false
  const mounting = mount({
    prepare(host) {
      prepare(host)
      const get = host.orca.settings.get
      host.orca.settings.get = async (key) => {
        if (failing) throw new Error('settings offline')
        return await get(key)
      }
    },
  })
  await lastClock!.advance(SECOND)
  state.host!.changeSettings({ demoData: true })
  failing = true
  letGo!()
  const m = await mounting
  await m.clock.advance(4 * SECOND)
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: 'off' })
  failing = false
  await m.clock.advance(MINUTE)
  assert.deepEqual(dataReads(m), [])
  assert.equal((await snapshotOf(m)).bots.length, 6, 'the demo, from the retry')
})

test('AC-4: of two changes answered out of order, the later one stays', async () => {
  const { state, prepare } = heldSettings(false)
  const m = await mount({ prepare })
  await m.clock.advance(SECOND)
  state.holding = true
  m.host.changeSettings({ visibleSeconds: 30 })
  await m.clock.advance(SECOND)
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(SECOND)
  for (let i = 0; i < 5 && state.held.length > 0; i++) {
    state.held.pop()!()
    await m.clock.advance(SECOND)
  }
  const reads = dataReads(m).length
  await visibleFor(m, 2 * MINUTE)
  assert.equal(dataReads(m).length, reads)
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: 'off' })
  assert.equal((await snapshotOf(m)).score.needsYou, 4, 'the demo')
})

test('AC-4: settings changed while the first demo data loads are followed', async () => {
  const load = Promise.withResolvers<DemoFixture>()
  let host: FakeOrca | undefined
  const mounting = mount({ settings: { demoData: true }, loadDemo: () => load.promise, prepare: (h) => (host = h) })
  await lastClock!.advance(SECOND)
  host!.changeSettings({ demoData: false })
  await lastClock!.advance(SECOND)
  load.resolve(structuredClone(hubFixture))
  const m = await mounting
  await m.clock.advance(MINUTE)
  assert.ok(dataReads(m).length > 0)
  assert.deepEqual(await m.host.request('presence.report', { panelId: 'frame-1' }), { tier: 'visible' })
})

async function turnToDemo() {
  const loads: PromiseWithResolvers<DemoFixture>[] = []
  letGo = () => loads.forEach((load) => load.reject(new Error('let go')))
  const m = await mount({
    loadDemo: () => {
      loads.push(Promise.withResolvers<DemoFixture>())
      return loads.at(-1)!.promise
    },
    relations: 'store',
  })
  await visibleFor(m, 10 * MINUTE)
  const live = (await m.host.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
  assert.deepEqual([live.snapshot.bots.length, live.snapshot.graph.structure], [6, 'hub'])
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(0)
  return { m, loads, live, reads: dataReads(m).length }
}

const shownLists = (snapshot: Snapshot) =>
  (['bots', 'items', 'agents', 'automations', 'flows', 'signals'] as const).filter((list) => snapshot[list].length > 0)

async function assertBlank(m: Mounted, afterRev: number) {
  const { rev, snapshot } = (await m.host.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
  assert.ok(rev > afterRev)
  assert.deepEqual([shownLists(snapshot), snapshot.graph.edges, snapshot.score.needsYou], [[], [], 0])
  assert.ok(m.host.postsOf('snapshot.changed').some((p) => (p as { rev: number }).rev === rev), 'the panel heard of it')
}

test('AC-4: turning demoData on takes live data off at once, before the demo has loaded', async () => {
  const { m, loads, live } = await turnToDemo()
  await assertBlank(m, live.rev)
  assert.equal(m.host.statusUpdates().at(-1)!.text, '봇 보드')
  loads[0]!.resolve(structuredClone(hubFixture))
  await m.clock.advance(0)
  const { rev: _rev, ...demo } = demoSnapshot()
  const { rev: _shownRev, ...shown } = await snapshotOf(m)
  assert.deepEqual(shown, demo)
  assert.equal(loads.length, 1)
})

test('AC-4: a demo that cannot be loaded shows nothing, is logged, and is tried again on a refresh or the next turning on', async () => {
  const { m, loads, live, reads } = await turnToDemo()
  loads[0]!.reject(new Error('no such file'))
  await visibleFor(m, 5 * MINUTE)
  await assertBlank(m, live.rev)
  assert.equal(m.host.logs.filter((l) => l.includes('demo')).length, 1)
  assert.ok(m.host.logs.every((l) => !l.includes('no such file')))
  assert.deepEqual([dataReads(m).length, loads.length], [reads, 1])

  assert.deepEqual(await m.host.request('refresh.now'), { started: false })
  loads[1]!.reject(new Error('no such file'))
  await m.clock.advance(0)
  await assertBlank(m, live.rev)

  m.host.changeSettings({ demoData: false })
  await m.clock.advance(0)
  assert.equal((await snapshotOf(m)).bots.length, 6, 'live again')
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(0)
  loads[2]!.resolve(structuredClone(hubFixture))
  await m.clock.advance(0)
  assert.equal((await snapshotOf(m)).builtAt, T0, 'the demo')
  await m.host.command('refresh')
  assert.equal(loads.length, 3, 'once loaded, it is kept')
})

test('AC-4: a demo loaded after demoData was turned off again is not shown', async () => {
  const { m, loads } = await turnToDemo()
  m.host.changeSettings({ demoData: false })
  await m.clock.advance(0)
  loads[0]!.resolve(structuredClone(hubFixture))
  await m.clock.advance(0)
  assert.notEqual((await snapshotOf(m)).builtAt, T0)
  assert.equal((await snapshotOf(m)).bots.length, 6)
})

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

test('AC-5: refresh.progress gets to its total when a bot leaves the list meanwhile', async () => {
  const fixture = structuredClone(hubFixture)
  const list = fixture.responses['bot list --json'] as { result: { bots: unknown[] } }
  list.result.bots = list.result.bots.slice(0, 2)
  const m = await mount({ fixture })
  await visibleFor(m, 10 * MINUTE + 10 * SECOND) // the bucket is full: the refresh reads its whole plan
  list.result.bots.pop()
  assert.deepEqual(await m.host.request('refresh.now'), { started: true })
  await visibleFor(m, 3 * MINUTE)
  assert.equal((await snapshotOf(m)).bots.length, 1)
  assert.deepEqual(m.host.postsOf('refresh.progress').at(-1), { done: 4, total: 4 })
})

test('AC-5: a bot that leaves before the rest of the refresh is read goes out of the total, unread', async () => {
  const fixture = structuredClone(hubFixture)
  const list = fixture.responses['bot list --json'] as { result: { bots: { id: string }[] } }
  const m = await mount({ fixture })
  assert.equal((await snapshotOf(m)).bots.length, 6)
  const left = list.result.bots.pop()!
  const before = m.reader.calls.length
  assert.deepEqual(await m.host.request('refresh.now'), { started: true })
  await visibleFor(m, 15 * MINUTE)
  const progress = m.host.postsOf('refresh.progress') as { done: number; total: number }[]
  assert.deepEqual([progress[0], progress.at(-1)], [{ done: 0, total: 9 }, { done: 8, total: 8 }])
  assert.deepEqual(progress.map((p) => p.done), progress.map((p) => p.done).sort((a, b) => a - b))
  assert.ok(m.reader.calls.slice(before).every(({ query }) => query.kind !== 'bot.item.list' || query.bot !== left.id))
})

test('AC-5: snapshot.changed is posted when the rev moves, never for the same rev', async () => {
  const m = await mount({ settings: { staleNeedsYouMinutes: 1440 } })
  await visibleFor(m, 15 * MINUTE)
  const revs = (m.host.postsOf('snapshot.changed') as { rev: number }[]).map((p) => p.rev)
  assert.ok(revs.length > 1)
  assert.deepEqual(revs, revs.map((_, i) => i + 2), 'one post per new rev, in order')
  const latest = (await m.host.request('snapshot.get')) as { rev: number }
  assert.equal(latest.rev, revs.at(-1))

  const readsBefore = dataReads(m).length
  await visibleFor(m, 3 * MINUTE)
  assert.ok(dataReads(m).length > readsBefore)
  assert.equal(m.host.postsOf('snapshot.changed').length, revs.length)
})

test('AC-5: every answer and every post has been through JSON once', async (t) => {
  const parsed = new WeakSet<object>()
  const parse = JSON.parse
  t.mock.method(JSON, 'parse', (text: string) => {
    const value = parse(text) as unknown
    if (typeof value === 'object' && value !== null) parsed.add(value)
    return value
  })
  const m = await mount()
  m.host.orca.panels.post = (event, payload) => {
    assert.ok(parsed.has(payload as object), `post ${event}`)
    m.host.posts.push({ event, payload })
  }
  const answers: [string, unknown][] = [
    ['presence.report', { panelId: 'frame-1' }], ['snapshot.get', undefined], ['layout.get', undefined], ['refresh.now', undefined],
    ['navigate', { target: { kind: 'agent', key: 'ag-none' } }],
    ['layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'Ops' } }],
  ]
  for (const [name, input] of answers) assert.ok(parsed.has((await m.host.handle(name, input)) as object), name)
  await visibleFor(m, 2 * MINUTE)
  const { rev } = (await m.host.request('snapshot.get')) as { rev: number }
  const unchanged = (await m.host.handle('snapshot.get', { haveRev: rev })) as object
  assert.deepEqual([unchanged, parsed.has(unchanged)], [{ rev, unchanged: true }, true], 'unchanged')
  assert.deepEqual([...new Set(m.host.posts.map((p) => p.event))].sort(), ['layout.changed', 'refresh.progress', 'snapshot.changed'])
})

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

test('AC-6: the Scheduler plans from the Snapshot: every bot', async () => {
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const itemBots = new Set(m.reader.calls.flatMap((c) => (c.query.kind === 'bot.item.list' ? [c.query.bot] : [])))
  assert.deepEqual([...itemBots].sort(), demoSnapshot().bots.map((b) => b.id).sort())
})

const WORKSPACE = { workspaceId: 'w', kind: 'worktree', path: '/demo/ws-1', branch: 'b' }
const EVENTS: [string, unknown][] = [
  ['agent.status.changed', { workspaceId: 'w', paneKey: 'p', state: 'working', receivedAt: T0 }],
  ['workspace.created', WORKSPACE],
  ['workspace.removed', WORKSPACE],
]
for (const [event, payload] of EVENTS) {
  test(`AC-6: ${event} brings worktree ps forward to the next turn`, async () => {
    const m = await mount()
    await visibleFor(m, 3 * MINUTE)
    const at = (kind: string) => m.reader.calls.filter((c) => c.query.kind === kind).map((c) => c.at)
    while (at('worktree.ps').at(-1) !== at('orchestration.inbox').at(-1)) await visibleFor(m, 5 * SECOND)
    const before = at('worktree.ps').at(-1)!
    await m.host.emit(event, payload)
    await visibleFor(m, 30 * SECOND)
    const nextTurn = at('orchestration.inbox').find((t) => t > before)!
    assert.ok(nextTurn - before < 60 * SECOND)
    assert.ok(at('worktree.ps').includes(nextTurn), 'worktree ps in the next turn')
  })
}

test('AC-6: by default the relations.v1 store is updated with what was read and its relations are shown', async () => {
  const m = await mount({ relations: 'store' })
  await visibleFor(m, 15 * MINUTE)
  const answer = (await m.host.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
  assert.equal(answer.snapshot.graph.structure, 'hub')
  assert.deepEqual(primaryNames(answer.snapshot), HUB_PRIMARY)
  assert.equal(answer.rev, (m.host.postsOf('snapshot.changed') as { rev: number }[]).at(-1)!.rev, 'the panel heard of it')
  const stored = m.host.storage.get('relations.v1') as { schema: number; pairs: Record<string, unknown> }
  assert.equal(stored.schema, 1)
  assert.ok(Object.keys(stored.pairs).length > 0)
})

test('AC-6: relations wait until every known bot had its chats read once, well or not', async () => {
  const fixture = structuredClone(hubFixture)
  const ids = demoSnapshot().bots.map((b) => b.id)
  delete fixture.responses[`bot chats --bot ${ids.at(-1)} --json`]
  const given: string[][] = []
  const m = await mount({ fixture, relations: fakeRelations({ update: async (raw) => void given.push(Object.keys(raw.chats ?? {}).sort()) }) })
  const chatsTried = () => new Set(m.reader.calls.flatMap((c) => (c.query.kind === 'bot.chats' ? [c.query.bot] : [])))
  while (chatsTried().size < ids.length) {
    assert.deepEqual(given, [], `${chatsTried().size} of ${ids.length} bots' chats read`)
    await visibleFor(m, 5 * SECOND)
  }
  await visibleFor(m, MINUTE)
  assert.ok(given.length > 0, 'a failed read counts: the others are not held up')
  for (const chats of given) assert.deepEqual(chats, [...ids].sort())
})

test('AC-6: with no bots at all there is nothing to wait for', async () => {
  const fixture = structuredClone(hubFixture)
  fixture.responses['bot list --json'] = { ok: true, result: { bots: [] } }
  let updates = 0
  const m = await mount({ fixture, relations: fakeRelations({ update: async () => void updates++ }) })
  await m.clock.advance(MINUTE)
  assert.ok(updates > 0)
})

test('AC-6: a bot that joins holds relations back until its chats were read; its mail is counted then', async () => {
  const fixture = structuredClone(hubFixture)
  const list = fixture.responses['bot list --json'] as { result: { bots: { id: string; name: string }[] } }
  const everyone = list.result.bots
  const bots = everyone.filter((b) => b.name !== 'bot-e')
  list.result.bots = bots
  const inbox = Object.entries(fixture.responses).find(([k]) => k.startsWith('orchestration inbox '))![1] as { result: { messages: unknown[] } }
  const messages = inbox.result.messages
  inbox.result.messages = []
  const m = await mount({ fixture, relations: 'store' })
  await visibleFor(m, 10 * MINUTE)
  list.result.bots = everyone
  while (!(await snapshotOf(m)).bots.some((b) => b.name === 'bot-e')) await visibleFor(m, 5 * SECOND)
  inbox.result.messages = messages
  await visibleFor(m, 15 * MINUTE)
  assert.deepEqual(primaryNames(await snapshotOf(m)), HUB_PRIMARY)
})

type Mail = { id: string; sequence: number; type: string; from_handle: string; to_handle: string }

function movingHub() {
  const fixture = structuredClone(hubFixture)
  const list = fixture.responses['bot list --json'] as { result: { bots: { id: string; name: string; chats: { count: number } }[] } }
  const inbox = Object.entries(fixture.responses).find(([k]) => k.startsWith('orchestration inbox '))![1] as { result: { messages: Mail[] } }
  const everyone = list.result.bots
  const messages = inbox.result.messages
  const chatsOf = (name: string) => {
    const id = everyone.find((b) => b.name === name)!.id
    return (fixture.responses[`bot chats --bot ${id} --json`] as { result: { chats: { id: string }[] } }).result.chats
  }
  const handleOf = (name: string) => `orca_session_id:${chatsOf(name)[0]!.id}`
  const mail = (sequence: number, from: string, to: string, type = 'handoff'): Mail => ({
    ...structuredClone(messages[0]!), id: `msg-${sequence}`, sequence, type, from_handle: from, to_handle: to,
  })
  return { fixture, list: list.result, inbox: inbox.result, everyone, messages, chatsOf, handleOf, mail }
}

const NOBODYS_CHAT = '00000000-0000-4000-8000-0000000fffff'
const NOBODY = `orca_session_id:${NOBODYS_CHAT}`

async function untilNext(m: Mounted, kind: string, later: (ms: number) => Promise<void> = (ms) => visibleFor(m, ms)) {
  const count = () => m.reader.calls.filter((c) => c.query.kind === kind).length
  for (const before = count(); count() === before; ) await later(SECOND)
}

const givenSequences = (raw: RawInput) => (raw.inbox?.data?.messages ?? []).map((m) => m.sequence)

test('AC-6: a bot and its mail that come together are counted as when the bot came first', async () => {
  const outcomes = []
  for (const mailFirst of [false, true]) {
    const hub = movingHub()
    hub.list.bots = hub.everyone.filter((b) => b.name !== 'bot-e')
    hub.inbox.messages = []
    const m = await mount({ fixture: hub.fixture, relations: 'store' })
    await visibleFor(m, 10 * MINUTE)
    hub.list.bots = hub.everyone
    if (mailFirst) {
      hub.inbox.messages = hub.messages
      const changedAt = m.reader.calls.length
      await untilNext(m, 'bot.list')
      const kinds = m.reader.calls.slice(changedAt).map((c) => c.query.kind)
      assert.ok(kinds.indexOf('orchestration.inbox') < kinds.indexOf('bot.list'), 'the mail came before the list')
    } else {
      while ((await snapshotOf(m)).bots.length < 6) await visibleFor(m, 5 * SECOND)
      hub.inbox.messages = hub.messages
    }
    await visibleFor(m, 15 * MINUTE)
    const names = primaryNames(await snapshotOf(m))
    await deactivate()
    const { lastSequence, pairs } = m.host.storage.get('relations.v1') as { lastSequence: number; pairs: object }
    outcomes.push({ names, lastSequence, pairs: Object.keys(pairs).sort() })
  }
  assert.deepEqual(outcomes[0]!.names, HUB_PRIMARY)
  assert.equal(outcomes[0]!.lastSequence, 9)
  assert.deepEqual(outcomes[1], outcomes[0])
})

test('AC-6: mail with an address nobody has waits for the bot list after it, then goes with what came meanwhile', async () => {
  for (const panel of ['visible', 'hidden']) {
    const hub = movingHub()
    const given: RawInput[] = []
    const m = await mount({ fixture: hub.fixture, relations: fakeRelations({ update: async (raw) => void given.push(raw) }) })
    const later = (ms: number) => (panel === 'visible' ? visibleFor(m, ms) : m.clock.advance(ms))
    await visibleFor(m, 15 * MINUTE)
    assert.ok(givenSequences(given.at(-1)!).includes(9), 'nothing to wait for')
    await later(2 * MINUTE)

    const before = given.length
    const changedAt = m.reader.calls.length
    const since = () => m.reader.calls.slice(changedAt).map((c) => c.query.kind)
    hub.inbox.messages = [hub.mail(10, NOBODY, hub.handleOf('hub')), hub.mail(11, hub.handleOf('bot-a'), hub.handleOf('bot-b'))]
    while (!since().includes('orchestration.inbox')) await later(100)
    hub.inbox.messages = [hub.mail(12, hub.handleOf('bot-c'), hub.handleOf('bot-d'))]
    const listedAfter = () => since().indexOf('bot.list', since().indexOf('orchestration.inbox'))
    for (let i = 0; i < 3000 && listedAfter() < 0; i++) {
      assert.deepEqual(given.slice(before).filter((raw) => givenSequences(raw).some((n) => n > 9)), [], panel)
      await later(100)
    }
    assert.ok(listedAfter() >= 0)
    await later(MINUTE)
    const counted = given.slice(before).map((raw) => givenSequences(raw).filter((n) => n > 9)).filter((ns) => ns.length > 0)
    assert.deepEqual(counted[0]!.slice(0, 2), [10, 11], `${panel}: kept, though the mailbox has moved on`)
    assert.ok(counted.flat().includes(12))
    await deactivate()
  }
})

test('AC-6: mail after the one that waits goes with it, each once, and known mail goes at once again', async () => {
  const hub = movingHub()
  const given: RawInput[] = []
  const m = await mount({ fixture: hub.fixture, relations: fakeRelations({ update: async (raw) => void given.push(raw) }) })
  await visibleFor(m, 15 * MINUTE)
  hub.inbox.messages = [hub.mail(10, NOBODY, hub.handleOf('hub'), 'question')]
  await visibleFor(m, 5 * MINUTE)
  assert.deepEqual(givenSequences(given.at(-1)!), [10])
  hub.inbox.messages = [hub.mail(11, hub.handleOf('bot-a'), hub.handleOf('bot-b')), hub.mail(12, NOBODY, NOBODY, 'worker_done')]
  const after = given.length
  await untilNext(m, 'orchestration.inbox')
  assert.deepEqual(givenSequences(given[after]!), [11, 12], 'mail that is no evidence does not wait')
})

test('AC-6: with mail from nobody always coming in, relations still move on and a new bot is still counted', async () => {
  const hub = movingHub()
  hub.list.bots = hub.everyone.filter((b) => b.name !== 'bot-e')
  hub.inbox.messages = hub.messages.slice(0, 4)
  const m = await mount({ fixture: hub.fixture, relations: 'store' })
  let sequence = 9
  let movedOnAt: number | undefined
  for (let i = 0; i < 60; i++) {
    hub.inbox.messages = [hub.mail(++sequence, NOBODY, hub.handleOf('hub'), 'status')]
    if (i === 30) hub.inbox.messages.push(hub.mail(++sequence, hub.handleOf('hub'), hub.handleOf('bot-e')))
    if (i === 30) await untilNext(m, 'orchestration.inbox')
    if (i === 30) hub.list.bots = hub.everyone
    await untilNext(m, 'orchestration.inbox')
    const stored = m.host.storage.get('relations.v1') as { lastSequence: number } | undefined
    if (stored && stored.lastSequence > 9) movedOnAt ??= i
  }
  assert.ok(movedOnAt !== undefined, 'before the mail stopped')
  hub.inbox.messages = []
  await visibleFor(m, 15 * MINUTE)
  assert.ok(primaryNames(await snapshotOf(m)).includes('hub->bot-e'))
  await deactivate()
  assert.equal((m.host.storage.get('relations.v1') as { lastSequence: number }).lastSequence, sequence)
})

test('AC-6: mail of a new chat of a known bot waits until that chat is read', async () => {
  const hub = movingHub()
  hub.inbox.messages = []
  const m = await mount({ fixture: hub.fixture, relations: 'store' })
  await visibleFor(m, 10 * MINUTE)
  hub.inbox.messages = [hub.mail(10, hub.handleOf('hub'), NOBODY)]
  const chats = hub.chatsOf('bot-e')
  chats.push({ ...structuredClone(chats[0]!), id: NOBODYS_CHAT })
  hub.everyone.find((b) => b.name === 'bot-e')!.chats.count++
  await visibleFor(m, 15 * MINUTE)
  assert.deepEqual(primaryNames(await snapshotOf(m)), ['hub->bot-e'])
})

for (const order of [['bot-c', 'bot-d'], ['bot-d', 'bot-c']]) {
  test(`AC-6: mail to a new chat two bots share makes neither of them a relation, chats read ${order.join(' then ')}`, async () => {
    const hub = movingHub()
    const targets = order.map((name) => hub.everyone.find((b) => b.name === name)!)
    hub.list.bots = [...hub.everyone.filter((b) => !targets.includes(b)), ...targets]
    hub.inbox.messages = []
    const m = await mount({ fixture: hub.fixture, relations: 'store' })
    await visibleFor(m, 12 * MINUTE)
    assert.deepEqual(primaryNames(await snapshotOf(m)), [])

    hub.inbox.messages = [hub.mail(51, hub.handleOf('bot-a'), NOBODY)]
    let mailRead = false
    const chatsRead: string[] = []
    const read = m.reader.read
    m.reader.read = (query) => {
      if (query.kind === 'orchestration.inbox') mailRead = true
      if (query.kind === 'bot.list' && mailRead && targets.every((b) => hub.chatsOf(b.name).every((c) => c.id !== NOBODYS_CHAT))) {
        for (const bot of targets) {
          bot.chats.count++
          hub.chatsOf(bot.name).push({ ...structuredClone(hub.chatsOf(bot.name)[0]!), id: NOBODYS_CHAT })
        }
        chatsRead.length = 0
      }
      if (query.kind === 'bot.chats') chatsRead.push(query.bot)
      return read(query)
    }
    await visibleFor(m, 15 * MINUTE)
    assert.deepEqual([...new Set(chatsRead)].filter((id) => targets.some((b) => b.id === id)), targets.map((b) => b.id))
    await deactivate()
    const { lastSequence, pairs } = m.host.storage.get('relations.v1') as { lastSequence: number; pairs: object }
    assert.deepEqual({ lastSequence, pairs }, { lastSequence: 51, pairs: {} })
  })
}

test('AC-6: a chat count that moved before the mail came does not hold it back', async () => {
  const outcomes = []
  for (const movedBefore of [false, true]) {
    const hub = movingHub()
    hub.inbox.messages = [hub.mail(50, hub.handleOf('bot-a'), hub.handleOf('bot-b'))]
    const m = await mount({ fixture: hub.fixture, relations: 'store' })
    await visibleFor(m, 12 * MINUTE)
    const hidden = (ms: number) => m.clock.advance(ms)
    await hidden(3 * MINUTE)
    if (movedBefore) hub.everyone.find((b) => b.name === 'bot-c')!.chats.count++
    await untilNext(m, 'bot.list', hidden)
    await untilNext(m, 'bot.list', hidden)
    const before = m.reader.calls.length
    hub.inbox.messages = [hub.mail(51, NOBODY, hub.handleOf('bot-a'))]
    await hidden(30 * MINUTE)
    assert.ok(m.reader.calls.slice(before).every((c) => c.query.kind !== 'bot.chats'))
    await deactivate()
    outcomes.push((m.host.storage.get('relations.v1') as { lastSequence: number }).lastSequence)
  }
  assert.deepEqual(outcomes, [51, 51])
})

test('AC-6: mail that waits does not hold back the mail before it, counted before a bot of it leaves', async () => {
  const outcomes = []
  const [sender, receiver] = ['bot-a', 'bot-b'].map((name) => movingHub().everyone.find((b) => b.name === name)!.id)
  for (const strangerAfter of [false, true]) {
    const hub = movingHub()
    hub.inbox.messages = []
    const m = await mount({ fixture: hub.fixture, relations: 'store' })
    await visibleFor(m, 12 * MINUTE)
    assert.deepEqual((await snapshotOf(m)).graph.edges, [])

    hub.inbox.messages = [hub.mail(51, hub.handleOf('bot-a'), hub.handleOf('bot-b'))]
    if (strangerAfter) hub.inbox.messages.push(hub.mail(52, hub.handleOf('bot-a'), NOBODY))
    let mailRead = false
    let left = false
    const read = m.reader.read
    m.reader.read = (query) => {
      if (query.kind === 'orchestration.inbox') mailRead = true
      if (query.kind === 'bot.list' && mailRead && !left) {
        hub.list.bots = hub.everyone.filter((b) => b.id !== receiver)
        left = true
      }
      return read(query)
    }
    await visibleFor(m, 5 * MINUTE)
    assert.equal((await snapshotOf(m)).bots.length, 5)
    hub.list.bots = hub.everyone
    await visibleFor(m, 10 * MINUTE)
    await deactivate()
    const { lastSequence, pairs } = m.host.storage.get('relations.v1') as { lastSequence: number; pairs: object }
    outcomes.push({ lastSequence, pairs: Object.keys(pairs) })
  }
  const pairs = [`${sender}|${receiver}`]
  assert.deepEqual(outcomes, [{ lastSequence: 51, pairs }, { lastSequence: 52, pairs }])
})

test('AC-6: the mail before mail that waits is updated alone, again after a failure, and then not repeated', async () => {
  const hub = movingHub()
  const attempts: { sequences: number[]; failed: boolean }[] = []
  let failing = false
  const m = await mount({
    fixture: hub.fixture,
    relations: fakeRelations({
      async update(raw) {
        attempts.push({ sequences: givenSequences(raw), failed: failing })
        if (!failing) return
        failing = false
        throw new Error('storage offline')
      },
    }),
  })
  await visibleFor(m, 15 * MINUTE)
  const before = attempts.length
  hub.inbox.messages = [hub.mail(51, hub.handleOf('bot-a'), hub.handleOf('bot-b')), hub.mail(52, NOBODY, hub.handleOf('bot-a'))]
  failing = true
  const readsFrom = m.reader.calls.length
  await untilNext(m, 'bot.list')
  const kinds = m.reader.calls.slice(readsFrom).map((c) => c.query.kind)
  assert.ok(kinds.lastIndexOf('bot.list') - kinds.indexOf('orchestration.inbox') > 2, 'reads came in while the mail waited')
  await visibleFor(m, 5 * MINUTE)
  const withNew = attempts.slice(before).filter(({ sequences }) => sequences.includes(51))
  assert.deepEqual(withNew.slice(0, 3), [
    { sequences: [51], failed: true },
    { sequences: [51], failed: false },
    { sequences: [51, 52], failed: false },
  ])
})

test('AC-6: mail the mailbox no longer shows is kept for the next update when one fails', async () => {
  const hub = movingHub()
  let failing = true
  const given: RawInput[] = []
  const m = await mount({
    fixture: hub.fixture,
    relations: fakeRelations({
      async update(raw) {
        if (failing) throw new Error('storage offline')
        given.push(raw)
      },
    }),
  })
  await visibleFor(m, 15 * MINUTE)
  hub.inbox.messages = [hub.mail(10, hub.handleOf('bot-a'), hub.handleOf('bot-b'))]
  await untilNext(m, 'orchestration.inbox')
  failing = false
  await untilNext(m, 'orchestration.inbox')
  assert.deepEqual(givenSequences(given[0]!), [1, 2, 3, 4, 5, 6, 7, 8, 10])
})

test('AC-6: relation updates run one at a time, each on the reads of its moment, and each result is shown', async () => {
  const fixture = structuredClone(hubFixture)
  const list = fixture.responses['bot list --json'] as { result: { bots: { id: string; name: string }[] } }
  const everyone = list.result.bots
  list.result.bots = everyone.filter((b) => b.name !== 'bot-e')
  const [from, to] = everyone.map((b) => b.id)
  const gates: (() => void)[] = []
  let held = true
  letGo = () => {
    held = false
    gates.forEach((open) => open())
  }
  const given: { raw: RawInput; then: RawInput }[] = []
  let running = 0
  let relations: Relations | null = null
  const m = await mount({
    fixture,
    relations: fakeRelations({
      async update(raw, now) {
        given.push({ raw, then: structuredClone(raw) })
        assert.equal(++running, 1, 'one at a time')
        await new Promise<void>((resolve) => (held ? gates.push(resolve) : resolve()))
        running--
        relations = { edges: [{ from, to, kind: 'delegates', score: gates.length, mutual: false, primary: true, lastAt: now }], structure: 'hub' }
      },
      current: () => ({ relations }),
    }),
  })
  const edgeScores = async () => (await snapshotOf(m)).graph.edges.map((e) => e.score)
  for (let i = 0; i < 100 && gates.length === 0; i++) await visibleFor(m, 5 * SECOND)
  await visibleFor(m, MINUTE)
  assert.equal(given.length, 1, 'reads went on, the next updates wait')
  assert.deepEqual(await edgeScores(), [], 'a Snapshot without the update still going on')

  list.result.bots = everyone
  await visibleFor(m, 10 * MINUTE)
  assert.equal((await snapshotOf(m)).bots.length, everyone.length)
  for (let i = 0; i < 1000 && running > 0; i++) {
    gates.at(-1)!()
    await m.clock.advance(0)
    assert.deepEqual(await edgeScores(), [gates.length - running], "the finished update's result")
  }
  assert.ok(given.length > 2)
  for (const { raw, then } of given) {
    assert.deepEqual(raw, then, 'what an update was given does not change under it')
    assert.deepEqual(Object.keys(raw.chats!).sort(), raw.bots!.data!.bots.map((b) => b.id).sort())
  }
  assert.deepEqual([given[0]!.raw, given.at(-1)!.raw].map((raw) => raw.bots!.data!.bots.length), [5, 6])
})

test('AC-6: a relation update that fails is logged and the worker goes on', async () => {
  let updates = 0
  const m = await mount({
    relations: fakeRelations({
      update: async () => {
        updates++
        throw new Error('storage offline')
      },
      current: () => ({ relations: { edges: [], structure: 'mixed' } }),
    }),
  })
  await visibleFor(m, 10 * MINUTE)
  assert.ok(updates > 1, 'the next updates still come')
  assert.ok(m.host.logs.some((l) => l.includes('relations')))
  assert.ok(m.host.logs.every((l) => !l.includes('storage offline')), 'the failure text stays out of the log')
  assert.equal((await snapshotOf(m)).graph.structure, 'mixed')
})

test('AC-6: an update that ends while the demo shows leaves the demo as it is', async () => {
  const gate = Promise.withResolvers<void>()
  letGo = gate.resolve
  let updates = 0
  const m = await mount({
    relations: fakeRelations({
      update: () => {
        updates++
        return gate.promise
      },
      current: () => ({ relations: { edges: [], structure: 'mixed' } }),
    }),
  })
  for (let i = 0; i < 100 && updates === 0; i++) await visibleFor(m, 5 * SECOND)
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(0)
  const shown = await m.host.request('snapshot.get')
  gate.resolve()
  await m.clock.advance(MINUTE)
  assert.deepEqual(await m.host.request('snapshot.get'), shown)
  assert.equal((await snapshotOf(m)).graph.structure, 'hub')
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

test('AC-8: deactivate waits for the read going on, stops every timer, saves, then lets go of everything', async () => {
  const order: string[] = []
  const relations: RelationsSource = {
    update: async (raw: RawInput) => void order.push(`update:${raw.bots!.data!.bots.length}/${Object.keys(raw.chats ?? {}).length}`),
    current: () => ({ relations: null }),
    flush: async () => void order.push('flush'),
    dispose: () => undefined,
  }
  const m = await mount({ delayMs: 2 * SECOND, relations })
  await m.host.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'Ops' } })
  await visibleFor(m, 10 * MINUTE)
  assert.ok(order.length > 0 && order.every((o) => o === 'update:6/6'), "relations start once every bot's chats were read")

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

  const again = await mount({ settings: { demoData: true } })
  assert.deepEqual(await again.host.request('snapshot.get', { haveRev: 1 }), { rev: 1, unchanged: true })
  assert.equal(((await again.host.request('layout.get')) as { rev: number }).rev, 0)
})

test('AC-8: deactivate waits for the relation update going on, then saves the layout and the relations, then disposes', async () => {
  const order: string[] = []
  const gate = Promise.withResolvers<void>()
  letGo = gate.resolve
  const m = await mount({
    relations: fakeRelations({
      async update() {
        order.push('update')
        await gate.promise
        order.push('updated')
      },
      current: () => ({ relations: { edges: [], structure: order.includes('updated') ? 'mixed' : 'flat' } }),
      flush: async () => void order.push(`flush, handlers ${m.host.registered() > 0 ? 'still there' : 'gone'}`),
      dispose: () => void order.push('dispose'),
    }),
  })
  m.host.orca.storage.set = async (key) => void order.push(`set ${key}`)
  for (let i = 0; i < 100 && order.length === 0; i++) await visibleFor(m, 5 * SECOND)
  const reads = m.reader.calls.length
  await m.host.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'Ops' } })
  const posts = m.host.posts.length
  let done = false
  const stopping = deactivate().then(() => (done = true))
  await m.clock.advance(MINUTE)
  assert.equal(done, false, 'deactivate waits for the update')
  assert.deepEqual(order, ['update'])
  gate.resolve()
  await stopping
  assert.deepEqual(order.filter((o) => !o.startsWith('update')), ['set layout.v1', 'flush, handlers still there', 'dispose'])
  assert.equal(order.filter((o) => o === 'update').length, order.filter((o) => o === 'updated').length)
  assert.deepEqual([m.reader.calls.length, m.host.posts.length], [reads, posts], 'nothing read or posted after')
  assert.equal(m.host.registered(), 0)
})

test('AC-8: relations that cannot be saved are reported, and everything is still let go of', async () => {
  let disposed = 0
  const m = await mount({
    relations: fakeRelations({
      flush: async () => {
        throw new Error('storage offline')
      },
      dispose: () => void disposed++,
    }),
  })
  await assert.rejects(deactivate(), /storage offline/)
  assert.equal(disposed, 1)
  assert.equal(m.host.registered(), 0)
  assert.equal(m.clock.pending(), 0)
})

test('AC-8: the next activation goes on from the relations deactivate saved', async () => {
  const first = await mount({ relations: 'store' })
  await visibleFor(first, 15 * MINUTE)
  await deactivate()
  const saved = first.host.storage.get('relations.v1')
  assert.ok(saved)

  const fixture = structuredClone(hubFixture)
  for (const [command, response] of Object.entries(fixture.responses)) {
    if (command.startsWith('orchestration inbox ')) (response as { result: { messages: unknown[] } }).result.messages = []
  }
  const again = await mount({ fixture, relations: 'store' })
  again.host.storage.set('relations.v1', saved)
  await visibleFor(again, 15 * MINUTE)
  assert.deepEqual(primaryNames(await snapshotOf(again)), HUB_PRIMARY)
})

const HOST_NAVIGATION = ['workspace.list', 'workspace.open', 'terminal.focus']
const botNamed = (snapshot: Snapshot, name: string) => snapshot.bots.find((b) => b.name === name)!
const homeNames = (snapshot: Snapshot) => snapshot.bots.flatMap((b) => (b.home ? [b.name] : []))
const hubPaths = worktreesOf(hubFixture).map((w) => w.path)
const toBot = (id: string) => ({ target: { kind: 'bot', botId: id } })
const toAgent = (paneKey: string) => ({ target: { kind: 'agent', key: agentKey('agent', paneKey) } })

test('#13 AC-3: a bot of the live board goes to its home workspace by the id workspace.list gives it', async () => {
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const snapshot = await snapshotOf(m)
  assert.equal(homeNames(snapshot).length, 6)
  m.host.calls.length = 0
  assert.deepEqual(await m.host.request('navigate', toBot(botNamed(snapshot, 'bot-b').id)), { how: 'workspace' })
  assert.deepEqual(m.host.callsOf(...HOST_NAVIGATION), [
    { method: 'workspace.list', params: undefined },
    { method: 'workspace.open', params: { workspaceId: 'list-2' } },
  ])
})

test('#13 AC-2: an agent of the live board goes to its terminal, or to its workspace when that fails', async () => {
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const { paneKey } = worktreesOf(hubFixture)[2]!.agents[0]!
  m.host.calls.length = 0
  assert.deepEqual(await m.host.request('navigate', toAgent(paneKey)), { how: 'terminal' })
  assert.deepEqual(m.host.callsOf(...HOST_NAVIGATION), [{ method: 'terminal.focus', params: { terminalId: paneKey } }])
  m.host.answers['terminal.focus'] = { focused: false }
  assert.deepEqual(await m.host.request('navigate', toAgent(paneKey)), { how: 'workspace' })
  assert.deepEqual(m.host.callsOf('workspace.open'), [{ method: 'workspace.open', params: { workspaceId: 'list-2' } }])
  assert.deepEqual(await m.host.request('navigate', toAgent('nobody')), { how: 'none' })
})

test('#13 AC-3: Bot.home follows workspace.list with each read of the bots or the worktrees', async () => {
  const m = await mount()
  m.host.answers['workspace.list'] = workspaceList([...hubPaths.slice(0, 3), hubPaths[2]!])
  await visibleFor(m, 3 * MINUTE)
  assert.deepEqual(homeNames(await snapshotOf(m)), ['hub', 'bot-a'])
  const revs = m.host.postsOf('snapshot.changed').length
  m.host.answers['workspace.list'] = workspaceList(hubPaths)
  await visibleFor(m, 2 * MINUTE)
  assert.equal(homeNames(await snapshotOf(m)).length, 6)
  assert.ok(m.host.postsOf('snapshot.changed').length > revs, 'the panel heard of it')
  assert.deepEqual(m.host.callsOf('workspace.open', 'terminal.focus'), [], 'only a person moves')
})

test('#13 AC-3: no bot has a home while workspace.list fails or the host does not offer what it takes', async () => {
  for (const method of ['workspace.list', 'workspace.open']) {
    const without = await mount({ prepare: (host) => void host.notOffered.add(method) })
    await visibleFor(without, 3 * MINUTE)
    const snapshot = await snapshotOf(without)
    assert.deepEqual([snapshot.bots.length, homeNames(snapshot)], [6, []])
    assert.deepEqual(await without.host.request('navigate', toBot(snapshot.bots[0]!.id)), { how: 'none' })
    assert.deepEqual(without.host.callsOf(...HOST_NAVIGATION), [])
    await deactivate()
  }
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const offline = Promise.reject(new Error('offline at /demo/hub'))
  offline.catch(() => undefined)
  m.host.answers['workspace.list'] = offline
  await visibleFor(m, 2 * MINUTE)
  assert.deepEqual(homeNames(await snapshotOf(m)), [])
  assert.ok(m.host.logs.every((l) => !l.includes('offline')))
})

test('#13 AC-3: a workspace created or removed, or a move, brings Bot.home up to date at once', async () => {
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const listed = () => m.host.callsOf('workspace.list').length
  const steps: [string[], () => Promise<unknown>][] = [
    [hubPaths.slice(1), () => m.host.emit('workspace.removed', WORKSPACE)],
    [hubPaths, () => m.host.emit('workspace.created', WORKSPACE)],
    [hubPaths.slice(1), () => m.host.request('navigate', toBot(botNamed(demoSnapshot(), 'hub').id))],
  ]
  for (const [paths, step] of steps) {
    const before = listed()
    m.host.answers['workspace.list'] = workspaceList(paths)
    await step()
    await m.clock.advance(0)
    assert.equal(homeNames(await snapshotOf(m)).length, paths.length)
    assert.equal(listed(), before + 1)
  }
  const before = listed()
  await m.host.emit('agent.status.changed', { workspaceId: null, paneKey: 'p', state: 'working', receivedAt: T0 })
  await m.clock.advance(0)
  assert.equal(listed(), before)
})

for (const [ac, who, target] of [
  ['AC-3', 'a bot', (snapshot: Snapshot) => toBot(botNamed(snapshot, 'bot-b').id)],
  ['AC-2', 'an agent whose terminal is not focused', () => toAgent(worktreesOf(hubFixture)[2]!.agents[0]!.paneKey)],
] as const) {
  test(`#13 ${ac}: ${who} is not moved to by a list older than the one Bot.home follows`, async () => {
    const m = await mount()
    await visibleFor(m, 3 * MINUTE)
    m.host.answers['terminal.focus'] = { focused: false }
    const older = Promise.withResolvers<unknown>()
    letGo = () => older.resolve(workspaceList([]))
    m.host.answers['workspace.list'] = older.promise
    const listed = m.host.callsOf('workspace.list').length
    const moving = m.host.request('navigate', target(await snapshotOf(m)))
    await m.clock.advance(0)
    assert.equal(m.host.callsOf('workspace.list').length, listed + 1)

    m.host.answers['workspace.list'] = workspaceList([...hubPaths, hubPaths[2]!])
    await m.host.emit('workspace.created', WORKSPACE)
    await m.clock.advance(0)
    assert.equal(botNamed(await snapshotOf(m), 'bot-b').home, false)

    older.resolve(workspaceList(hubPaths))
    assert.deepEqual([await moving, m.host.callsOf('workspace.open')], [{ how: 'none' }, []])
  })
}

type HubWorktree = ReturnType<typeof worktreesOf>[number]
for (const [ac, what, target, remove, left] of [
  [
    'AC-3',
    'a bot that loses its home',
    (snapshot: Snapshot) => toBot(botNamed(snapshot, 'bot-b').id),
    (row: HubWorktree) => void (row.botHome = false),
    { home: false, agent: true },
  ],
  [
    'AC-2',
    'an agent that goes away, its terminal not focused,',
    () => toAgent(worktreesOf(hubFixture)[2]!.agents[0]!.paneKey),
    (row: HubWorktree) => void (row.agents = []),
    { home: true, agent: false },
  ],
] as const) {
  test(`#13 ${ac}: ${what} while the workspaces are listed is not moved to where it was`, async () => {
    const fixture = structuredClone(hubFixture)
    const row = worktreesOf(fixture)[2]!
    const key = agentKey('agent', row.agents[0]!.paneKey)
    const shown = (snapshot: Snapshot) => ({
      home: botNamed(snapshot, 'bot-b').home,
      agent: snapshot.agents.some((a) => a.key === key),
    })
    const m = await mount({ fixture })
    await visibleFor(m, 3 * MINUTE)
    assert.deepEqual(shown(await snapshotOf(m)), { home: true, agent: true })
    m.host.answers['terminal.focus'] = { focused: false }
    const list = Promise.withResolvers<unknown>()
    letGo = () => list.resolve(workspaceList([]))
    m.host.answers['workspace.list'] = list.promise
    const listed = m.host.callsOf('workspace.list').length
    const moving = m.host.request('navigate', target(await snapshotOf(m)))
    await m.clock.advance(0)
    assert.equal(m.host.callsOf('workspace.list').length, listed + 1)

    remove(row)
    m.host.answers['workspace.list'] = workspaceList(hubPaths)
    await visibleFor(m, 2 * MINUTE)
    assert.deepEqual(shown(await snapshotOf(m)), left)

    list.resolve(workspaceList(hubPaths))
    assert.deepEqual([await moving, m.host.callsOf('workspace.open')], [{ how: 'none' }, []])
  })
}

test('#13 AC-5: in demo mode nothing is asked of the host to navigate, and the demo homes stay', async () => {
  const m = await mount({ settings: { demoData: true } })
  m.host.answers['workspace.list'] = workspaceList([])
  const snapshot = await snapshotOf(m)
  assert.equal(homeNames(snapshot).length, 6)
  for (const target of [toBot(snapshot.bots[0]!.id), { target: { kind: 'agent', key: snapshot.agents[0]!.key } }]) {
    assert.deepEqual(await m.host.request('navigate', target), { how: 'none' })
  }
  for (const [event, payload] of EVENTS) await m.host.emit(event, payload)
  await m.clock.advance(10 * MINUTE)
  assert.deepEqual(m.host.callsOf(...HOST_NAVIGATION), [])
  assert.deepEqual(await snapshotOf(m), snapshot)
})

test('#13 AC-5: turning demoData on stops asking the host; off asks it again at once', async () => {
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const { paneKey } = worktreesOf(hubFixture)[0]!.agents[0]!
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(0)
  m.host.calls.length = 0
  assert.deepEqual(await m.host.request('navigate', toAgent(paneKey)), { how: 'none' }, 'though it was read before')
  await m.host.emit('workspace.removed', WORKSPACE)
  await visibleFor(m, 3 * MINUTE)
  assert.deepEqual(m.host.callsOf(...HOST_NAVIGATION), [])

  m.host.answers['workspace.list'] = workspaceList(hubPaths.slice(0, 1))
  m.host.changeSettings({ demoData: false })
  await m.clock.advance(0)
  assert.deepEqual(homeNames(await snapshotOf(m)), ['hub'])
})

test('#13 AC-5: a list that comes back while the demo shows leaves the demo as it is', async () => {
  const m = await mount()
  await visibleFor(m, 3 * MINUTE)
  const list = Promise.withResolvers<unknown>()
  letGo = () => list.resolve(workspaceList([]))
  m.host.answers['workspace.list'] = list.promise
  await m.host.emit('workspace.removed', WORKSPACE)
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(0)
  const shown = await m.host.request('snapshot.get')
  list.resolve(workspaceList([]))
  await m.clock.advance(0)
  assert.deepEqual(await m.host.request('snapshot.get'), shown)
})

test('#13 AC-5: deactivate waits for a move and a list going on, then nothing more is asked or posted', async () => {
  const starts = [
    (m: Mounted) => m.host.request('navigate', toBot(botNamed(demoSnapshot(), 'hub').id)),
    (m: Mounted) => m.host.emit('workspace.removed', WORKSPACE),
  ]
  for (const start of starts) {
    const m = await mount()
    await visibleFor(m, 3 * MINUTE)
    const list = Promise.withResolvers<unknown>()
    letGo = () => list.resolve(workspaceList([]))
    m.host.answers['workspace.list'] = list.promise
    const started = start(m)
    const posts = m.host.posts.length
    let done = false
    const stopping = deactivate().then(() => (done = true))
    await assert.rejects(m.host.request('navigate', toAgent('p')), isCode('unavailable'))
    await m.clock.advance(MINUTE)
    assert.equal(done, false)
    list.resolve(workspaceList([]))
    await Promise.all([started, stopping])
    const calls = m.host.calls.length
    await m.clock.advance(MINUTE)
    assert.deepEqual([m.host.posts.length, m.host.calls.length], [posts, calls])
  }
})

const MASCOT_URI = 'data:image/svg+xml;base64,PHN2Zy8+'
const HUB_IDS = rawInputFromFixture(hubFixture).bots!.data!.bots.map((b) => b.id)
const avatarsOf = (snapshot: Snapshot) => snapshot.bots.map((b) => [b.avatarKey, b.fallback])
const hubAvatars = () =>
  createFakeAvatars({ [HUB_IDS[0]!]: { avatarKey: 'mascot:A1' }, [HUB_IDS[1]!]: { avatarKey: null, fallback: '🦊' } }, { 'mascot:A1': MASCOT_URI })
const askedKeys = ['mascot:A1', `upload:${HUB_IDS[0]}:v1`]

test('#16 AC-4: the Snapshot has avatar keys and texts but no picture; avatar.get answers the pictures', async () => {
  const avatars = hubAvatars()
  const m = await mount({ avatars })
  const snapshot = await snapshotOf(m)
  assert.deepEqual(avatarsOf(snapshot).slice(0, 3), [['mascot:A1', 'H'], [null, '🦊'], [null, 'B']])
  assert.deepEqual(await m.host.request('avatar.get', { keys: askedKeys }), { avatars: { [askedKeys[0]!]: MASCOT_URI, [askedKeys[1]!]: null } })
  await visibleFor(m, 2 * MINUTE)
  assert.ok(!JSON.stringify(await m.host.request('snapshot.get')).includes('data:image/'))
  assert.ok(!JSON.stringify(m.host.posts).includes('data:image/'))
  assert.ok(m.host.postsOf('snapshot.changed').length > 0)
})

test('#16 AC-5: avatars are synced on each good bot list and worktree list, with what was read then', async () => {
  const avatars = hubAvatars()
  const m = await mount({ avatars })
  await visibleFor(m, MINUTE)
  const lists = m.reader.calls.filter((c) => ['bot.list', 'worktree.ps'].includes(c.query.kind))
  assert.ok(lists.length > 1)
  assert.equal(avatars.synced.length, lists.length)
  assert.deepEqual(avatars.synced.at(-1)!.bots!.data!.bots.map((b) => b.id), HUB_IDS)
  const { rev } = await snapshotOf(m)
  avatars.metas = { [HUB_IDS[0]!]: { avatarKey: 'mascot:B1' } }
  await visibleFor(m, MINUTE)
  assert.deepEqual(avatarsOf(await snapshotOf(m)).slice(0, 2), [['mascot:B1', 'H'], [null, 'B']])
  assert.ok((await snapshotOf(m)).rev > rev)

  const syncs = avatars.synced.length
  m.reader.failAll(true)
  await visibleFor(m, 2 * MINUTE)
  assert.equal(avatars.synced.length, syncs, 'a failed read is nothing new')
  assert.equal(avatarsOf(await snapshotOf(m))[0]![0], 'mascot:B1')
})

test('#16: syncs run one after another, and a failed one is logged and leaves the next to run', async () => {
  const avatars = hubAvatars()
  const first = Promise.withResolvers<void>()
  letGo = () => first.resolve()
  avatars.waitsFor = first.promise
  const m = await mount({ avatars })
  await visibleFor(m, MINUTE)
  assert.equal(avatars.synced.length, 1)
  assert.deepEqual(avatarsOf(await snapshotOf(m))[0], [null, 'H'])
  avatars.waitsFor = null
  first.reject(new Error('/demo/hub is broken'))
  await m.clock.advance(0)
  assert.ok(avatars.synced.length > 1)
  assert.deepEqual(avatarsOf(await snapshotOf(m))[0], ['mascot:A1', 'H'])
  assert.equal(m.host.logs.filter((l) => l.includes('avatar')).length, 1)
  assert.ok(m.host.logs.every((l) => !l.includes('/demo/hub')))
})

test('#16 AC-5: in demo mode, or before the settings were read, avatar.get answers null and the disk is not read', async () => {
  const none = { avatars: { [askedKeys[0]!]: null, [askedKeys[1]!]: null } }
  const demo = hubAvatars()
  const m = await mount({ settings: { demoData: true }, avatars: demo })
  await visibleFor(m, MINUTE)
  assert.deepEqual(await m.host.request('avatar.get', { keys: askedKeys }), none)
  assert.ok((await snapshotOf(m)).bots.every((b) => b.avatarKey === null))
  await assert.rejects(m.host.request('avatar.get', { keys: ['x'] }), isCode('invalid_params'))
  assert.deepEqual([demo.synced, demo.asked], [[], []])
  await deactivate()

  const unread = hubAvatars()
  const { prepare } = failingSettings()
  const n = await mount({ avatars: unread, prepare })
  assert.deepEqual(await n.host.request('avatar.get', { keys: askedKeys }), none)
  assert.deepEqual([unread.synced, unread.asked], [[], []])
})

test('#16 AC-5: turning demo data on drops pictures on their way; turning it off syncs again', async () => {
  const avatars = hubAvatars()
  const m = await mount({ avatars })
  const held = Promise.withResolvers<void>()
  letGo = () => held.resolve()
  avatars.waitsFor = held.promise
  const asking = m.host.request('avatar.get', { keys: ['mascot:A1'] })
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(0)
  avatars.waitsFor = null
  held.resolve()
  assert.deepEqual(await asking, { avatars: { 'mascot:A1': null } })
  const [syncs, asks] = [avatars.synced.length, avatars.asked.length]
  await m.clock.advance(5 * MINUTE)
  assert.deepEqual([avatars.synced.length, avatars.asked.length], [syncs, asks])
  assert.ok((await snapshotOf(m)).bots.every((b) => b.avatarKey === null))
  m.reader.failAll(true)
  avatars.metas = { [HUB_IDS[0]!]: { avatarKey: 'mascot:B1' } }
  m.host.changeSettings({ demoData: false })
  await m.clock.advance(0)
  assert.equal(avatars.synced.length, syncs + 1)
  assert.equal(avatarsOf(await snapshotOf(m))[0]![0], 'mascot:B1')
})

test('#16 AC-5: avatar.get refuses bad input as invalid_params without reading', async () => {
  const avatars = hubAvatars()
  const m = await mount({ avatars })
  const bad: unknown[] = [undefined, {}, { keys: 'mascot:A1' }, { keys: Array(9).fill('mascot:A1') }, { keys: ['../avatar.png'] }, { keys: [], path: '/demo' }]
  for (const input of bad) await assert.rejects(m.host.request('avatar.get', input), isCode('invalid_params'), JSON.stringify(input))
  assert.deepEqual(avatars.asked, [])
})

for (const what of ['sync', 'get'] as const) {
  test(`#16: deactivate waits for a ${what} on its way, shows nothing after, and refuses new asks`, async () => {
    const avatars = hubAvatars()
    const held = Promise.withResolvers<void>()
    letGo = () => held.resolve()
    if (what === 'sync') avatars.waitsFor = held.promise
    const m = await mount({ avatars })
    avatars.waitsFor = held.promise
    const asking = what === 'get' ? m.host.request('avatar.get', { keys: ['mascot:A1'] }) : null
    const posts = m.host.posts.length
    let stopped = false
    const stopping = deactivate().then(() => (stopped = true))
    await m.clock.advance(MINUTE)
    assert.equal(stopped, false)
    await assert.rejects(m.host.request('avatar.get', { keys: [] }), isCode('unavailable'))
    held.resolve()
    await stopping
    await asking
    assert.equal(m.host.posts.length, posts)
    assert.equal(m.host.registered(), 0)
  })
}

const HUB_BOT = HUB_IDS[0]!
const asksHistory = (m: Mounted, input: unknown = { botId: HUB_BOT, number: 1 }) => m.host.request('item.history', input) as Promise<ItemHistoryAnswer>
const shows = (m: Mounted) => m.reader.calls.filter((c) => c.query.kind === 'bot.item.show')
const HUB_HISTORY: ItemHistoryAnswer = {
  events: [
    { id: 'ev_1_1', at: 1790841300000, kind: 'made', actor: 'hub', text: '배포 창 일정 확정' },
    { id: 'ev_1_2', at: 1790842500000, kind: 'status', actor: 'hub', text: '모든 사전 점검이 끝났습니다. 배포 시간대를 결정해 주세요.\n배포 창을 언제로 잡을까요?' },
  ],
  more: false,
  questionEventId: 'ev_1_2',
  questionText: '모든 사전 점검이 끝났습니다. 배포 시간대를 결정해 주세요.\n배포 창을 언제로 잡을까요?',
}

test('#9 AC-4: bot item show is read only when asked for, once each time, and the panel gets the history', async () => {
  const m = await mount()
  await visibleFor(m, 5 * MINUTE)
  await m.host.request('refresh.now')
  await m.host.command('refresh')
  await m.clock.advance(20 * SECOND)
  assert.deepEqual(shows(m), [], 'opening, polling and refreshing never read an item')
  await m.host.request('presence.report', { panelId: 'frame-1' })
  assert.deepEqual(await asksHistory(m), HUB_HISTORY)
  assert.deepEqual(shows(m).map((c) => c.query), [{ kind: 'bot.item.show', item: '1' }])
  const snapshot = await snapshotOf(m)
  assert.equal(snapshot.sources.find((s) => s.source === 'itemDetails')?.lastOkAt, null, 'what was asked for is not a part of the board')
})

test('#9 AC-4: without a token left nothing is read, and asking again later reads', async () => {
  const m = await mount()
  await visibleFor(m, MINUTE)
  let refused: unknown
  for (let i = 0; i < 40 && refused === undefined; i++) await asksHistory(m).catch((error: unknown) => (refused = error))
  assert.ok(isCode('unavailable')(refused))
  const before = shows(m).length
  await assert.rejects(asksHistory(m), isCode('unavailable'))
  assert.equal(shows(m).length, before)
  await m.clock.advance(6 * SECOND)
  assert.deepEqual(await asksHistory(m), HUB_HISTORY)
})

test('#9 AC-4: a read that fails, or an output that is no item, is unavailable; asking again reads again', async () => {
  const broken = structuredClone(hubFixture)
  broken.responses['bot item show 2 --json'] = { ok: true, result: { item: null, events: [] } }
  const m = await mount({ fixture: broken })
  await visibleFor(m, 10 * MINUTE)
  m.reader.failAll(true)
  await assert.rejects(asksHistory(m), isCode('unavailable'))
  m.reader.failAll(false)
  await assert.rejects(asksHistory(m, { botId: HUB_IDS[1]!, number: 2 }), isCode('unavailable'))
  assert.deepEqual(await asksHistory(m), HUB_HISTORY)
  assert.equal(shows(m).length, 3)
})

test('#9 AC-4: an item of another bot, or of nobody, is not told', async () => {
  const orphan = structuredClone(hubFixture)
  const shown = orphan.responses['bot item show 3 --json'] as { result: { item: { owner: unknown } } }
  shown.result.item.owner = null
  const m = await mount({ fixture: orphan })
  await visibleFor(m, 10 * MINUTE)
  await assert.rejects(asksHistory(m, { botId: HUB_IDS[1]!, number: 1 }), isCode('invalid_params'))
  await assert.rejects(asksHistory(m, { botId: HUB_IDS[2]!, number: 3 }), isCode('invalid_params'))
})

test('#9 AC-4: bad input is invalid_params and reads nothing', async () => {
  const m = await mount()
  await visibleFor(m, 10 * MINUTE)
  const bad: unknown[] = [
    undefined, {}, { botId: 'hub', number: 1 }, { botId: HUB_BOT, number: 0 }, { botId: HUB_BOT, number: 1, extra: 1 },
    { botId: HUB_BOT, number: 1_000_000_000 },
  ]
  for (const input of bad) await assert.rejects(m.host.request('item.history', input), isCode('invalid_params'), JSON.stringify(input))
  assert.deepEqual(shows(m), [])
})

test('#9 AC-4: in demo mode the demo answers, and nothing is read', async () => {
  const m = await mount({ settings: { demoData: true } })
  assert.deepEqual(await asksHistory(m), HUB_HISTORY)
  const none = { events: [], more: false }
  assert.deepEqual(await asksHistory(m, { botId: HUB_IDS[1]!, number: 1 }), none, 'the item of another bot')
  assert.deepEqual(await asksHistory(m, { botId: HUB_BOT, number: 999 }), none, 'not in the demo')
  await assert.rejects(asksHistory(m, { botId: HUB_BOT, number: 0 }), isCode('invalid_params'))
  assert.deepEqual(m.reader.calls, [])
})

test('#9 AC-4: demo data that cannot be loaded is unavailable, and asked for again the next time', async () => {
  let failing = true
  const m = await mount({
    settings: { demoData: true },
    loadDemo: async () => {
      if (failing) throw new Error('/demo/hub is broken')
      return structuredClone(hubFixture)
    },
  })
  await assert.rejects(asksHistory(m), isCode('unavailable'))
  failing = false
  assert.equal((await asksHistory(m)).questionText, HUB_HISTORY.questionText)
  assert.deepEqual(m.reader.calls, [])
})

test('#9 AC-4: before the settings were read nothing is read: they may say to read nothing', async () => {
  const { prepare } = failingSettings()
  const m = await mount({ prepare })
  await assert.rejects(asksHistory(m), isCode('unavailable'))
  assert.deepEqual(m.reader.calls, [])
})

async function untilRead(m: Mounted) {
  for (let i = 0; i < 60 && shows(m).length === 0; i++) await m.clock.advance(SECOND)
  assert.equal(shows(m).length, 1)
}

test('#9 AC-4: a real answer that comes back while the demo shows is dropped', async () => {
  const m = await mount({ delayMs: 5 * SECOND })
  await visibleFor(m, 2 * MINUTE)
  const dropped = assert.rejects(asksHistory(m), isCode('unavailable'))
  await untilRead(m)
  m.host.changeSettings({ demoData: true })
  await m.clock.advance(5 * SECOND)
  await dropped
})

test('#9 AC-4: deactivate waits for a history on its way, and refuses new asks', async () => {
  const m = await mount({ delayMs: 5 * SECOND })
  await visibleFor(m, 2 * MINUTE)
  const asking = asksHistory(m)
  let answered = false
  void asking.finally(() => (answered = true)).catch(() => undefined)
  await untilRead(m)
  let stopped = false
  const stopping = deactivate().then(() => (stopped = true))
  await m.clock.advance(SECOND)
  assert.deepEqual([answered, stopped], [false, false])
  await assert.rejects(asksHistory(m), isCode('unavailable'))
  await m.clock.advance(MINUTE)
  await stopping
  assert.deepEqual(await asking, HUB_HISTORY)
  assert.equal(m.host.registered(), 0)
})

test('#9 AC-4: deactivate waits for demo data on its way', async () => {
  let loads = 0
  const held = Promise.withResolvers<void>()
  letGo = () => held.resolve()
  const m = await mount({
    settings: { demoData: true },
    loadDemo: async () => {
      if (loads++ === 0) throw new Error('not yet')
      await held.promise
      return structuredClone(hubFixture)
    },
  })
  const asking = asksHistory(m)
  await m.clock.advance(0)
  let stopped = false
  const stopping = deactivate().then(() => (stopped = true))
  await m.clock.advance(MINUTE)
  assert.equal(stopped, false)
  held.resolve()
  await stopping
  assert.equal((await asking).questionText, HUB_HISTORY.questionText)
})

const staleOf = ({ items, signals }: Snapshot) =>
  signals.flatMap((s) => (s.kind === 'stale-needs-you' ? [[items.find((i) => i.uid === s.itemUid)!.number, s.thresholdMinutes]] : []))

// The hub demo's four decisions: 45, 15, 10 and 5 minutes old at T0.
const decisionNumbers = [...demoSnapshot().items].filter((i) => i.status === 'needs_you').map((i) => i.number)
const staleAt = (count: number, minutes: number) => decisionNumbers.slice(0, count).map((number) => [number, minutes])

for (const demoData of [true, false]) {
  test(`#17 AC-4: a new staleNeedsYouMinutes judges the ${demoData ? 'demo' : 'live'} snapshot again at once, with nothing read for it`, async () => {
    const m = await mount({ settings: { demoData } })
    if (!demoData) await visibleFor(m, 2 * MINUTE)
    const reads = dataReads(m).length
    const age = demoData ? 0 : 2
    assert.deepEqual(staleOf(await snapshotOf(m)), staleAt(1, 30))
    const change = async (staleNeedsYouMinutes: unknown) => {
      const before = m.host.postsOf('snapshot.changed').length
      const { rev } = (await m.host.request('snapshot.get')) as { rev: number }
      m.host.changeSettings({ staleNeedsYouMinutes })
      await m.clock.advance(0)
      const after = (await m.host.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
      return { stale: staleOf(after.snapshot), moved: after.rev - rev, posts: m.host.postsOf('snapshot.changed').slice(before), rev: after.rev }
    }
    const shorter = await change(15 + age)
    assert.deepEqual([shorter.stale, shorter.moved, shorter.posts], [staleAt(1, 15 + age), 1, [{ rev: shorter.rev }]], 'exactly as old is not stale')
    assert.deepEqual((await change(14 + age)).stale, staleAt(2, 14 + age))
    assert.deepEqual((await change(5)).stale, staleAt(demoData ? 3 : 4, 5))
    assert.deepEqual((await change(1440)).stale, [])
    const same = await change(1440)
    assert.deepEqual([same.moved, same.posts], [0, []])
    assert.equal(dataReads(m).length, reads)
  })
}

test('#17 AC-4: staleNeedsYouMinutes out of its range, or not a whole number, is 30', async () => {
  for (const staleNeedsYouMinutes of [4, 1441, 15.5, '15', null]) {
    const m = await mount({ settings: { demoData: true, staleNeedsYouMinutes } })
    assert.deepEqual(staleOf(await snapshotOf(m)), staleAt(1, 30), String(staleNeedsYouMinutes))
    await deactivate()
  }
  for (const [minutes, count] of [[5, 3], [1440, 0]] as const) {
    const m = await mount({ settings: { demoData: true, staleNeedsYouMinutes: minutes } })
    assert.deepEqual(staleOf(await snapshotOf(m)), staleAt(count, minutes))
    await deactivate()
  }
})

test('#17 AC-4: settings changed again and again, or while the demo loads, end with the last one', async () => {
  const { m, loads } = await turnToDemo()
  m.host.changeSettings({ staleNeedsYouMinutes: 5 })
  await m.clock.advance(0)
  m.host.changeSettings({ staleNeedsYouMinutes: 14 })
  await m.clock.advance(0)
  loads[0]!.resolve(structuredClone(hubFixture))
  await m.clock.advance(0)
  assert.deepEqual(staleOf(await snapshotOf(m)), staleAt(2, 14))
  for (const minutes of [5, 1440, 44]) m.host.changeSettings({ staleNeedsYouMinutes: minutes })
  await m.clock.advance(0)
  assert.deepEqual([staleOf(await snapshotOf(m)), loads.length], [staleAt(1, 44), 1])
})

test('#17 AC-4: a change that comes with the demo being turned on or off is followed', async () => {
  const m = await mount({ settings: { demoData: true } })
  m.host.changeSettings({ demoData: false, staleNeedsYouMinutes: 14 })
  await visibleFor(m, MINUTE)
  assert.deepEqual(staleOf(await snapshotOf(m)), staleAt(2, 14))
  m.host.changeSettings({ demoData: true, staleNeedsYouMinutes: 5 })
  await m.clock.advance(0)
  assert.deepEqual(staleOf(await snapshotOf(m)), staleAt(3, 5))
})

const told = (m: Mounted) => m.host.callsOf('notifications.show').map((c) => (c.params as { body: string }).body)
const HUB_WAITS = 'hub의 결정이 30분 넘게 기다리고 있습니다'
const NOTIFY = { notifyStaleDecisions: true }

test('#20 AC-1: by default, and with demo data, no notification is asked for and notify.v1 is not read', async () => {
  for (const settings of [{}, { demoData: true }, { demoData: true, ...NOTIFY }]) {
    const keys: string[] = []
    const m = await mount({
      settings,
      prepare(host) {
        const get = host.orca.storage.get
        host.orca.storage.get = async (key) => {
          keys.push(key)
          return await get(key)
        }
      },
    })
    await visibleFor(m, 10 * MINUTE)
    m.host.changeSettings({ staleNeedsYouMinutes: 5 })
    await m.clock.advance(MINUTE)
    assert.ok(staleOf(await snapshotOf(m)).length >= 3, 'decisions are stale')
    assert.deepEqual([told(m), keys.includes('notify.v1'), m.host.storage.has('notify.v1')], [[], false, false])
    await deactivate()
  }
})

test('#20 AC-2: a decision is told of when a read finds it past the threshold, and once', async () => {
  const m = await mount({ settings: { ...NOTIFY, staleNeedsYouMinutes: 50 } })
  await visibleFor(m, 4 * MINUTE)
  assert.equal((await snapshotOf(m)).score.needsYou, 4)
  assert.deepEqual(told(m), [])
  await visibleFor(m, 2 * MINUTE)
  assert.deepEqual(told(m), ['hub의 결정이 50분 넘게 기다리고 있습니다'])
  await visibleFor(m, 20 * MINUTE)
  assert.equal(told(m).length, 1)
})

test('#20 AC-2: decisions that turn stale one after another are told of ten minutes apart, together', async () => {
  const m = await mount({ settings: NOTIFY })
  const at: number[] = []
  const call = m.host.orca.host.call
  m.host.orca.host.call = async (method, params) => {
    if (method === 'notifications.show') at.push(m.clock.now())
    return await call(method, params)
  }
  await m.clock.advance(MINUTE)
  assert.deepEqual(told(m), [HUB_WAITS])
  m.host.changeSettings({ staleNeedsYouMinutes: 14 })
  await visibleFor(m, 8 * MINUTE)
  assert.equal(staleOf(await snapshotOf(m)).length, 3)
  assert.equal(told(m).length, 1)
  await visibleFor(m, 4 * MINUTE)
  assert.deepEqual(told(m).slice(1), ['결정 3건이 14분 넘게 기다리고 있습니다 (bot-a, bot-b, bot-c)'])
  assert.ok(at.at(-1)! - T0 >= 10 * MINUTE)
})

test('#20 AC-2: turning it on, or a shorter threshold, tells of what is stale at once', async () => {
  const m = await mount()
  await visibleFor(m, 2 * MINUTE)
  const reads = dataReads(m).length
  m.host.changeSettings(NOTIFY)
  await m.clock.advance(0)
  assert.deepEqual([told(m), dataReads(m).length], [[HUB_WAITS], reads])
  m.host.changeSettings({ notifyStaleDecisions: false, staleNeedsYouMinutes: 5 })
  await m.clock.advance(30 * MINUTE)
  assert.equal(told(m).length, 1, 'off again')
  await deactivate()

  const n = await mount({ settings: { ...NOTIFY, staleNeedsYouMinutes: 1440 } })
  await visibleFor(n, 2 * MINUTE)
  assert.deepEqual(told(n), [])
  n.host.changeSettings({ staleNeedsYouMinutes: 30 })
  await n.clock.advance(0)
  assert.deepEqual(told(n), [HUB_WAITS])
})

test('#20 AC-2: demo data turned off tells of the live decisions; turned on, of nothing', async () => {
  const m = await mount({ settings: { ...NOTIFY, demoData: true } })
  await m.clock.advance(MINUTE)
  assert.deepEqual(told(m), [])
  m.host.changeSettings({ demoData: false })
  await visibleFor(m, MINUTE)
  assert.deepEqual(told(m), [HUB_WAITS])
})

test('#20 AC-3: after a restart a question told of is not told of again, a new one is', async () => {
  const m = await mount({ settings: NOTIFY })
  await visibleFor(m, MINUTE)
  assert.deepEqual(told(m), [HUB_WAITS])
  await deactivate()
  const stored = m.host.storage.get('notify.v1')
  const { sent } = stored as { sent: Record<string, number> }

  const fixture = structuredClone(hubFixture)
  const again = await mount({ settings: NOTIFY, fixture, prepare: (host) => void host.storage.set('notify.v1', stored) })
  await visibleFor(again, 12 * MINUTE)
  assert.deepEqual(told(again), [])
  const items = Object.entries(fixture.responses).find(([k]) => k.startsWith('bot item list '))![1] as {
    result: { items: { status: string; question: { eventId: string } | null }[] }
  }
  const asked = items.result.items.find((i) => i.status === 'needs_you')!
  asked.question!.eventId = 'ev_1_9'
  await visibleFor(again, 5 * MINUTE)
  assert.deepEqual(told(again), [HUB_WAITS])
  const keys = Object.keys((again.host.storage.get('notify.v1') as { sent: Record<string, number> }).sent)
  assert.deepEqual([keys.length, Object.keys(sent).every((k) => keys.includes(k))], [2, true])
})

test('#20: deactivate waits for a check going on; nothing is told after it starts', async () => {
  const stored = Promise.withResolvers<null>()
  letGo = () => stored.resolve(null)
  const m = await mount({
    settings: NOTIFY,
    prepare(host) {
      const get = host.orca.storage.get
      host.orca.storage.get = async (key) => (key === 'notify.v1' ? await stored.promise : await get(key))
    },
  })
  await visibleFor(m, MINUTE)
  let done = false
  const stopping = deactivate().then(() => (done = true))
  await m.clock.advance(MINUTE)
  assert.equal(done, false)
  stored.resolve(null)
  await stopping
  await m.clock.advance(MINUTE)
  assert.deepEqual([told(m), m.host.storage.has('notify.v1')], [[], false])
})

test('#20: deactivate waits for a notification on its way and saves that it was told', async () => {
  const shown = Promise.withResolvers<unknown>()
  letGo = () => shown.resolve({ delivered: true })
  const m = await mount({ settings: NOTIFY, prepare: (host) => void (host.answers['notifications.show'] = shown.promise) })
  await visibleFor(m, MINUTE)
  let done = false
  const stopping = deactivate().then(() => (done = true))
  await m.clock.advance(MINUTE)
  assert.deepEqual([told(m), done], [[HUB_WAITS], false])
  shown.resolve({ delivered: true })
  await stopping
  assert.equal(Object.keys((m.host.storage.get('notify.v1') as { sent: object }).sent).length, 1)
  const calls = m.host.calls.length
  await m.clock.advance(10 * MINUTE)
  assert.equal(m.host.calls.length, calls)
})

/** The hub demo where item 2 says in its title that it comes after item 1. */
function linkedFixture(): Fixture {
  const fixture = structuredClone(hubFixture)
  for (const [command, reply] of Object.entries(fixture.responses)) {
    if (!command.startsWith('bot item list ')) continue
    const { items } = (reply as { result: { items: { number: number; title: string }[] } }).result
    for (const item of items) if (item.number === 2) item.title += ' #1'
  }
  return fixture
}

const linksIn = ({ items }: Snapshot) =>
  items.flatMap((i) => (i.related.length > 0 ? [[i.number, i.related.map((uid) => items.find((o) => o.uid === uid)!.number), Object.values(i.relatedConfidence!)]] : []))

const LINKS = [[1, [2], ['low']], [2, [1], ['low']]]

const linkedMount = (settings: Record<string, unknown>) => {
  const fixture = linkedFixture()
  return mount({ settings, fixture, loadDemo: async () => structuredClone(fixture) })
}

for (const demoData of [true, false]) {
  const kind = demoData ? 'demo' : 'live'

  test(`#19 AC-1: correlateItems is off unless the setting is true: the ${kind} snapshot has no links`, async () => {
    for (const correlateItems of [undefined, false, 'true', 1, null]) {
      const m = await linkedMount({ demoData, ...(correlateItems === undefined ? {} : { correlateItems }) })
      if (!demoData) await visibleFor(m, 2 * MINUTE)
      const snapshot = await snapshotOf(m)
      assert.equal(snapshot.items.length, 7)
      assert.ok(snapshot.items.every((i) => i.related.length === 0 && !Object.hasOwn(i, 'relatedConfidence')), String(correlateItems))
      await deactivate()
    }
  })

  test(`#19 AC-2: turning correlateItems on and off shows the links of the ${kind} snapshot at once, with nothing read for it and no number changed`, async () => {
    const m = await linkedMount({ demoData })
    if (!demoData) await visibleFor(m, 2 * MINUTE)
    const reads = dataReads(m).length
    const off = await snapshotOf(m)
    const change = async (correlateItems: boolean) => {
      const before = m.host.postsOf('snapshot.changed').length
      m.host.changeSettings({ correlateItems })
      await m.clock.advance(0)
      const { rev, snapshot } = (await m.host.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
      return { rev, snapshot, posts: m.host.postsOf('snapshot.changed').slice(before) }
    }
    const on = await change(true)
    assert.deepEqual(linksIn(on.snapshot), LINKS)
    assert.deepEqual([on.rev, on.posts], [off.rev + 1, [{ rev: off.rev + 1 }]])
    assert.deepEqual([on.snapshot.score, on.snapshot.signals, on.snapshot.bots], [off.score, off.signals, off.bots])
    assert.deepEqual([(await change(true)).rev, (await change(true)).posts], [on.rev, []])
    const again = await change(false)
    assert.deepEqual(again.snapshot.items, off.items)
    assert.deepEqual(again.posts, [{ rev: on.rev + 1 }])
    assert.equal(dataReads(m).length, reads)
  })

  test(`#19: correlateItems on from the start links the ${kind} snapshot, and still does after a later read or another setting`, async () => {
    const m = await linkedMount({ demoData, correlateItems: true })
    if (!demoData) await visibleFor(m, 2 * MINUTE)
    assert.deepEqual(linksIn(await snapshotOf(m)), LINKS)
    m.host.changeSettings({ staleNeedsYouMinutes: 5 })
    await m.clock.advance(MINUTE)
    assert.deepEqual(linksIn(await snapshotOf(m)), LINKS)
  })
}

test('#19: a change of correlateItems that comes with the demo being turned on or off is followed', async () => {
  const m = await linkedMount({ demoData: true })
  m.host.changeSettings({ demoData: false, correlateItems: true })
  await visibleFor(m, MINUTE)
  assert.deepEqual(linksIn(await snapshotOf(m)), LINKS)
  m.host.changeSettings({ demoData: true, correlateItems: false })
  await m.clock.advance(0)
  assert.deepEqual(linksIn(await snapshotOf(m)), [])
  m.host.changeSettings({ correlateItems: true })
  await m.clock.advance(0)
  assert.deepEqual(linksIn(await snapshotOf(m)), LINKS)
})
