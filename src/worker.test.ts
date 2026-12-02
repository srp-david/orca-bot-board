// Runs src/worker.ts's activate(orca) over Orca's mock host (orca plugin test).
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import { createAvatarsStore } from './avatars.ts'
import { LAYOUT_ERROR_CODES, LAYOUT_SCHEMA, type Layout } from './board/layout.ts'
import { LAYOUT_BACKUP_KEY, LAYOUT_STORAGE_KEY } from './board/layout-store.ts'
import { rawInputFromFixture, type DemoFixture } from './model/demo-input.ts'
import { emptyRelationsState, evidenceFrom, infer, ingest } from './model/relations.ts'
import { agentKey, build, resolveHandles } from './model/snapshot.ts'
import type { ItemHistoryAnswer, Snapshot } from './protocol.ts'
import type { Query } from './reader/allowlist.ts'
import * as main from './worker'
import { createFakeClock, MINUTE, SECOND } from '../test/schedule-fakes.ts'
import { createFakeAvatars, createFixtureReader, workspaceList, worktreesOf } from '../test/worker-fakes.ts'
import hub from '../demo/fixtures/hub.json' with { type: 'json' }

/** No test here runs the real orca CLI: every read fails at once, and is counted. The Scheduler's
 *  clock only moves when a test moves it, so no real timer is left running. The demo fixture is
 *  loaded the way the worker loads it in Orca. */
const reads: Query[] = []
const failingReader = () => ({
  read: async (query: Query) => {
    reads.push(query)
    return { ok: false as const, error: { code: 'not_found' as const, message: 'no orca in tests' } }
  },
})
let clock = createFakeClock()
main.setWorkerDeps({ clock, reader: failingReader, avatars: () => createFakeAvatars() })

function fresh() {
  clock = createFakeClock()
  reads.length = 0
  main.setWorkerDeps({ clock, reader: failingReader, avatars: () => createFakeAvatars() })
  return clock
}

const dataReads = () => reads.filter((q) => !q.kind.startsWith('plugin.'))
const statusUpdates = (host: ReturnType<typeof mockHost>) =>
  host.callsOf('statusBar.update').map((p) => {
    const { text, tone, tooltip } = p as { text: string; tone: string; tooltip: string }
    return `${text}/${tone}/${tooltip}`
  })

test('AC-1: in demo mode snapshot.get answers the demo Snapshot and unchanged for its rev, with no reads', async () => {
  fresh()
  const worker = await mountWorker(main, { host: mockHost({ settings: { demoData: true } }) })
  try {
    const demo = hub as DemoFixture
    const raw = rawInputFromFixture(demo)
    const relations = infer(ingest(emptyRelationsState(), evidenceFrom(raw), demo.baseTime), resolveHandles(raw).botIds, demo.baseTime)
    const expected = build(raw, relations, demo.baseTime, null)
    const answer = (await worker.request('snapshot.get')) as { rev: number; snapshot: Snapshot }
    assert.deepEqual(answer, { rev: expected.rev, snapshot: expected })
    assert.equal(answer.snapshot.graph.structure, 'hub')
    assert.equal(answer.snapshot.graph.edges.filter((e) => e.primary).length, 5)
    assert.deepEqual(await worker.request('snapshot.get', { haveRev: expected.rev }), { rev: expected.rev, unchanged: true })
    assert.deepEqual(await worker.request('refresh.now'), { started: false })
    await clock.advance(10 * 60_000)
    assert.deepEqual(dataReads(), [])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('AC-2: the status bar shows the decisions waiting once, with numbers only in its tooltip', async () => {
  fresh()
  const host = mockHost({ settings: { demoData: true } })
  const worker = await mountWorker(main, { host })
  try {
    await clock.advance(5 * 60_000)
    assert.deepEqual(statusUpdates(host), ['결정 4/accent/결정 대기 4건'])
    assert.deepEqual(host.callsOf('statusBar.update'), [{ id: 'board', text: '결정 4', tone: 'accent', tooltip: '결정 대기 4건' }])
  } finally {
    await worker.deactivate()
  }
})

test('AC-2: reads that keep failing turn the status bar to the warning tone once', async () => {
  fresh()
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  try {
    await clock.advance(10 * 60_000)
    assert.ok(dataReads().length > 4, 'it kept reading')
    assert.deepEqual(statusUpdates(host), ['봇 보드/neutral/결정 대기 0건', '봇 보드/warning/결정 대기 0건 · Orca CLI를 읽지 못함'])
  } finally {
    await worker.deactivate()
  }
})

const BOT_1 = '00000000-0000-4000-8000-000000000001'
const BOT_2 = '00000000-0000-4000-8000-000000000002'

const layoutPosts = (worker: { posts: readonly { event: string }[] }) => worker.posts.filter((p) => p.event.startsWith('layout.'))

test('the worker activates and deactivates asking the host only for its settings and the status bar', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(layoutPosts(worker), [])
  assert.deepEqual(host.data().storage, {})
  await worker.deactivate()
  assert.deepEqual([...new Set(host.calls.map((c) => c.method))].sort(), ['settings.get', 'statusBar.update'])
})

test('AC-8: layout.get returns layout, layout.apply succeeds and posts layout.changed, conflict rejects', async () => {
  main.setLayoutContextProvider(() => ({
    knownBotIds: [BOT_1, BOT_2],
    graph: {
      bots: [BOT_1, BOT_2],
      parent: { [BOT_1]: null, [BOT_2]: BOT_1 },
      edges: [],
    },
  }))

  const host = mockHost()
  const worker = await mountWorker(main, { host })
  try {
    const initial = (await worker.request('layout.get')) as Layout
    assert.equal(initial.schema, LAYOUT_SCHEMA)
    assert.equal(initial.rev, 0)
    assert.equal(initial.mode, 'auto')
    assert.equal(initial.locked, true)

    // Valid edit -> succeeds, rev becomes 1, layout.changed { rev: 1 } posted
    const applied = (await worker.request('layout.apply', {
      baseRev: 0,
      op: { kind: 'groupCreate', name: 'Ops' },
    })) as { layout: Layout }
    assert.equal(applied.layout.rev, 1)
    assert.equal(applied.layout.mode, 'manual')
    assert.equal(applied.layout.groups[0].name, 'Ops')
    assert.deepEqual(layoutPosts(worker), [{ event: 'layout.changed', payload: { rev: 1 } }])

    // Conflict (stale baseRev 0) -> rejects with code 'conflict' and posts nothing new
    await assert.rejects(
      worker.request('layout.apply', {
        baseRev: 0,
        op: { kind: 'setLocked', locked: false },
      }),
      (err: unknown) => {
        const e = err as { code?: string }
        return e.code === 'conflict'
      },
    )
    assert.equal(layoutPosts(worker).length, 1)

    // Shape error -> rejects with code 'invalid_params'
    await assert.rejects(
      worker.request('layout.apply', {
        baseRev: 1,
        op: { kind: 'unknownOp' },
      }),
      (err: unknown) => {
        const e = err as { code?: string }
        return e.code === 'invalid_params'
      },
    )

    // Semantic error (cycle) -> rejects with code 'invalid_params' and reason prefix in message
    await assert.rejects(
      worker.request('layout.apply', {
        baseRev: 1,
        op: { kind: 'setParent', botId: BOT_1, parentId: BOT_2 },
      }),
      (err: unknown) => {
        const e = err as { code?: string; message?: string }
        return (
          e.code === 'invalid_params' &&
          typeof e.message === 'string' &&
          e.message.startsWith(`${LAYOUT_ERROR_CODES.cycle}:`)
        )
      },
    )

    // Semantic error (invalid group name) must NOT echo user input in error message
    const secretLikeName = 'X'.repeat(41)
    await assert.rejects(
      worker.request('layout.apply', {
        baseRev: 1,
        op: { kind: 'groupCreate', name: secretLikeName },
      }),
      (err: unknown) => {
        const e = err as { code?: string; message?: string }
        return (
          e.code === 'invalid_params' &&
          typeof e.message === 'string' &&
          e.message.startsWith(`${LAYOUT_ERROR_CODES.invalid_group_name}:`) &&
          !e.message.includes(secretLikeName)
        )
      },
    )

    // layout.get reflects updated layout; deactivate flushes to storage with no refusals
    const current = (await worker.request('layout.get')) as Layout
    assert.equal(current.rev, 1)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }

  assert.equal((host.data().storage[LAYOUT_STORAGE_KEY] as Layout).rev, 1)
})

test('AC-8 + AC-6: worker refuses edits on unknown newer schema without overwriting storage', async () => {
  const futureLayout = {
    schema: LAYOUT_SCHEMA + 3,
    rev: 4,
    updatedAt: 1_790_000_000_000,
    mode: 'manual',
    locked: false,
    groups: [],
    bots: {},
  }
  const host = mockHost({
    storage: { [LAYOUT_STORAGE_KEY]: futureLayout },
  })
  const worker = await mountWorker(main, { host })
  try {
    const loaded = (await worker.request('layout.get')) as Layout
    assert.equal(loaded.schema, LAYOUT_SCHEMA + 3)

    await assert.rejects(
      worker.request('layout.apply', {
        baseRev: 4,
        op: { kind: 'setLocked', locked: true },
      }),
      (err: unknown) => {
        const e = err as { code?: string; message?: string }
        return (
          e.code === 'invalid_params' &&
          typeof e.message === 'string' &&
          e.message.startsWith(`${LAYOUT_ERROR_CODES.read_only}:`)
        )
      },
    )
    assert.deepEqual(layoutPosts(worker), [])
  } finally {
    await worker.deactivate()
  }

  assert.deepEqual(host.data().storage[LAYOUT_STORAGE_KEY], futureLayout)
})

test('layout.apply rejects unknown keys as invalid_params before checking baseRev', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  const isInvalidParams = (err: unknown) => (err as { code?: string }).code === 'invalid_params'
  try {
    const lock = { kind: 'setLocked', locked: false }
    const rejected: unknown[] = [
      { baseRev: 0, op: lock, unexpected: 1 },
      { baseRev: 0, op: { ...lock, unexpected: 1 } },
      { baseRev: 0, op: { kind: 'place', botId: BOT_1, target: { kind: 'group', groupId: null, extra: 1 } } },
      { baseRev: 0, op: { kind: 'reset', locked: true } },
      // Own reserved keys as JSON would produce them
      JSON.parse('{"baseRev":0,"op":{"kind":"setLocked","locked":false,"__proto__":{"x":1}}}'),
      JSON.parse('{"baseRev":0,"op":{"kind":"setLocked","locked":false},"constructor":1}'),
      JSON.parse('{"baseRev":0,"op":{"kind":"setLocked","locked":false,"prototype":1}}'),
      // Shape is checked before baseRev: a stale request with an extra key is invalid_params, not conflict
      { baseRev: 99, op: { ...lock, unexpected: 1 } },
    ]
    for (const input of rejected) {
      await assert.rejects(worker.request('layout.apply', input as never), isInvalidParams)
    }

    const after = (await worker.request('layout.get')) as Layout
    assert.equal(after.rev, 0, 'no rejected request changed the layout')
    assert.deepEqual(layoutPosts(worker), [])
  } finally {
    await worker.deactivate()
  }
})

test('deactivate finishes an accepted edit, saves it, and refuses requests that arrive after it starts', async () => {
  const firstRead = Promise.withResolvers<{ value: null }>()
  const host = mockHost({ results: { 'storage.get': () => firstRead.promise } })
  const worker = await mountWorker(main, { host })

  const accepted = worker.request('layout.apply', {
    baseRev: 0,
    op: { kind: 'groupCreate', name: 'A' },
  }) as Promise<{ layout: Layout }>
  // The module's own deactivate: the mock's worker.deactivate() drops handlers before calling it,
  // which would hide how the worker answers a request that still reaches it while stopping.
  let deactivated = false
  const stopping = main.deactivate().then(() => (deactivated = true))

  await assert.rejects(
    worker.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'Late' } }),
    (err: unknown) => (err as { code?: string }).code === 'unavailable',
  )
  assert.equal(deactivated, false, 'deactivate waits for the accepted edit')

  firstRead.resolve({ value: null })
  const reply = await accepted
  assert.equal(reply.layout.rev, 1)
  await stopping
  await worker.deactivate()

  const stored = host.data().storage[LAYOUT_STORAGE_KEY] as Layout
  assert.equal(stored.rev, 1, 'the accepted edit is saved before deactivate returns')
  assert.deepEqual(stored.groups.map((g) => g.name), ['A'])
})

test('deactivate rejects when the final save fails', async () => {
  const host = mockHost({
    results: {
      'storage.set': () => {
        throw hostError('unavailable', 'storage offline')
      },
    },
  })
  const worker = await mountWorker(main, { host })
  const applied = (await worker.request('layout.apply', {
    baseRev: 0,
    op: { kind: 'groupCreate', name: 'A' },
  })) as { layout: Layout }
  assert.equal(applied.layout.rev, 1)

  await assert.rejects(worker.deactivate(), /storage offline/)
})

test('deactivate saves an edit accepted while a reset backup was failing, then reports the backup error', async () => {
  // A storage that keeps working for the main key; the backup write waits, then fails.
  const rows = new Map<string, unknown>()
  const backupStarted = Promise.withResolvers<void>()
  const backupRelease = Promise.withResolvers<void>()
  const results = {
    'storage.get': ({ key }: { key: string }) => ({ value: rows.has(key) ? structuredClone(rows.get(key)) : null }),
    'storage.set': async ({ key, value }: { key: string; value: unknown }) => {
      if (key === LAYOUT_BACKUP_KEY) {
        backupStarted.resolve()
        await backupRelease.promise
        throw hostError('unavailable', 'backup offline')
      }
      rows.set(key, structuredClone(value))
      return { ok: true }
    },
    'storage.delete': ({ key }: { key: string }) => {
      rows.delete(key)
      return { ok: true }
    },
  }

  const worker = await mountWorker(main, { host: mockHost({ results }) })
  await worker.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'A' } })
  await worker.request('layout.apply', { baseRev: 1, op: { kind: 'reset' } })
  // The auto save writes the reset (rev 2) to the main key, then waits on the backup
  await backupStarted.promise
  assert.equal((rows.get(LAYOUT_STORAGE_KEY) as Layout).rev, 2)

  // The mock host answers a request only once its host calls are idle, so C is sent first
  // and awaited after the backup write fails.
  const c = worker.request('layout.apply', {
    baseRev: 2,
    op: { kind: 'groupCreate', name: 'C' },
  }) as Promise<{ layout: Layout }>
  await new Promise((resolve) => setImmediate(resolve))
  // The module's own deactivate, as in the tests above; the mock's would drop handlers first.
  const stopping = main.deactivate()
  await new Promise((resolve) => setImmediate(resolve))
  backupRelease.resolve()
  assert.equal((await c).layout.rev, 3, 'edit C was accepted')
  await assert.rejects(stopping, /backup offline/)
  await worker.deactivate()

  const reopened = await mountWorker(main, { host: mockHost({ results }) })
  try {
    const layout = (await reopened.request('layout.get')) as Layout
    assert.equal(layout.rev, 3, 'the accepted edit C survived the restart')
    assert.deepEqual(layout.groups.map((g) => g.name), ['C'])
  } finally {
    await reopened.deactivate()
  }
})

test('deactivate reports both a lost reset backup and its own failed main key write', async () => {
  // The backup write waits, then fails; the main key write of edit C (rev 3) fails too.
  const rows = new Map<string, unknown>()
  const backupStarted = Promise.withResolvers<void>()
  const backupRelease = Promise.withResolvers<void>()
  const results = {
    'storage.get': ({ key }: { key: string }) => ({ value: rows.has(key) ? structuredClone(rows.get(key)) : null }),
    'storage.set': async ({ key, value }: { key: string; value: unknown }) => {
      if (key === LAYOUT_BACKUP_KEY) {
        backupStarted.resolve()
        await backupRelease.promise
        throw hostError('unavailable', 'backup offline')
      }
      if ((value as Layout).rev === 3) throw hostError('unavailable', 'main offline')
      rows.set(key, structuredClone(value))
      return { ok: true }
    },
    'storage.delete': ({ key }: { key: string }) => {
      rows.delete(key)
      return { ok: true }
    },
  }

  const worker = await mountWorker(main, { host: mockHost({ results }) })
  await worker.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: 'A' } })
  await worker.request('layout.apply', { baseRev: 1, op: { kind: 'reset' } })
  await backupStarted.promise
  assert.equal((rows.get(LAYOUT_STORAGE_KEY) as Layout).rev, 2)

  const c = worker.request('layout.apply', {
    baseRev: 2,
    op: { kind: 'groupCreate', name: 'C' },
  }) as Promise<{ layout: Layout }>
  await new Promise((resolve) => setImmediate(resolve))
  const stopping = main.deactivate()
  await new Promise((resolve) => setImmediate(resolve))
  backupRelease.resolve()
  assert.equal((await c).layout.rev, 3, 'edit C was accepted')
  await assert.rejects(stopping, (err: unknown) => {
    assert.ok(err instanceof AggregateError, `expected AggregateError, got ${String(err)}`)
    const messages = err.errors.map((e) => String((e as Error).message))
    assert.equal(messages.length, 2, messages.join(', '))
    assert.match(messages[0], /main offline/)
    assert.match(messages[1], /backup offline/)
    return true
  })
  // Reported once: a second deactivate has nothing left to report
  await main.deactivate()
  await worker.deactivate()
  assert.equal((rows.get(LAYOUT_STORAGE_KEY) as Layout).rev, 2)
})

test('the bot context provider belongs to one activation: deactivate releases it', async () => {
  main.setLayoutContextProvider(() => ({
    knownBotIds: [BOT_1],
    graph: { bots: [BOT_1], parent: { [BOT_1]: null }, edges: [] },
  }))
  const first = await mountWorker(main, { host: mockHost() })
  const withProvider = (await first.request('layout.apply', {
    baseRev: 0,
    op: { kind: 'groupCreate', name: 'A' },
  })) as { layout: Layout }
  assert.deepEqual(Object.keys(withProvider.layout.bots), [BOT_1])
  await first.deactivate()

  // Reactivated without setting a provider: back to the empty bot list
  const second = await mountWorker(main, { host: mockHost() })
  try {
    const reactivated = (await second.request('layout.apply', {
      baseRev: 0,
      op: { kind: 'groupCreate', name: 'B' },
    })) as { layout: Layout }
    assert.deepEqual(reactivated.layout.bots, {})
  } finally {
    await second.deactivate()
  }
})

const navigationCalls = (host: ReturnType<typeof mockHost>) =>
  host.calls.filter((c) => ['workspace.list', 'workspace.open', 'terminal.focus'].includes(c.method))
const isInvalidParams = (err: unknown) => (err as { code?: string }).code === 'invalid_params'

async function readEverything(worker: Awaited<ReturnType<typeof mountWorker>>, clock: ReturnType<typeof createFakeClock>) {
  for (let at = 0; at < 3 * MINUTE; at += 15 * SECOND) {
    await worker.request('presence.report', { panelId: 'frame-1' })
    await clock.advance(15 * SECOND)
  }
}

async function mountLive(
  results: Record<string, unknown>,
  avatars: main.WorkerDeps['avatars'] = () => createFakeAvatars(),
  settings: Record<string, string | number | boolean> = {},
) {
  const fixture = hub as DemoFixture
  const worktrees = worktreesOf(fixture)
  const clock = createFakeClock(fixture.baseTime)
  const reader = createFixtureReader(clock, fixture)
  main.setWorkerDeps({ clock, reader: () => reader, platform: 'linux', relationsSource: null, avatars })
  const host = mockHost({ results: { 'workspace.list': workspaceList(worktrees.map((w) => w.path)), ...results }, settings })
  const worker = await mountWorker(main, { host })
  await readEverything(worker, clock)
  const { snapshot } = (await worker.request('snapshot.get')) as { snapshot: Snapshot }
  const listed = navigationCalls(host).length
  return { worker, host, snapshot, worktrees, clock, reader, newCalls: () => navigationCalls(host).slice(listed) }
}

test('#13 AC-3, AC-5: navigate opens the home of a bot through allowed host calls only, refused by none', async () => {
  const { worker, host, snapshot, newCalls } = await mountLive({ 'workspace.open': { opened: true } })
  try {
    assert.deepEqual(snapshot.bots.map((b) => b.home), [true, true, true, true, true, true])
    assert.deepEqual(await worker.request('navigate', { target: { kind: 'bot', botId: snapshot.bots[1].id } }), { how: 'workspace' })
    assert.deepEqual(newCalls(), [
      { method: 'workspace.list', params: undefined },
      { method: 'workspace.open', params: { workspaceId: 'list-1' } },
    ])
    assert.deepEqual([worker.refusals, host.refusals], [[], []])
  } finally {
    await worker.deactivate()
  }
})

test('#13 AC-3: a bot whose home workspace is listed twice has no home and goes nowhere', async () => {
  const paths = worktreesOf(hub as DemoFixture).map((w) => w.path)
  const { worker, snapshot, newCalls } = await mountLive({ 'workspace.list': workspaceList([...paths, `${paths[1]}/`]) })
  try {
    assert.deepEqual(snapshot.bots.map((b) => b.home), [true, false, true, true, true, true])
    assert.deepEqual(await worker.request('navigate', { target: { kind: 'bot', botId: snapshot.bots[1].id } }), { how: 'none' })
    assert.deepEqual(newCalls().map((c) => c.method), ['workspace.list'])
  } finally {
    await worker.deactivate()
  }
})

test('#13 AC-2: navigate focuses the terminal of an agent, and opens its workspace when Orca does not', async () => {
  let focused: unknown = { focused: true }
  const { worker, worktrees, newCalls } = await mountLive({
    'terminal.focus': () => {
      if (focused instanceof Error) throw focused
      return focused
    },
    'workspace.open': { opened: true },
  })
  try {
    const { paneKey } = worktrees[0].agents[0]
    const toAgent = { target: { kind: 'agent', key: agentKey('agent', paneKey) } }
    assert.deepEqual(await worker.request('navigate', toAgent), { how: 'terminal' })
    assert.deepEqual(newCalls(), [{ method: 'terminal.focus', params: { terminalId: paneKey } }])
    for (const answer of [{ focused: false }, hostError('action_failed', 'no such terminal')]) {
      focused = answer
      assert.deepEqual(await worker.request('navigate', toAgent), { how: 'workspace' })
    }
    assert.deepEqual(newCalls().slice(1).map((c) => c.method), [
      'terminal.focus', 'workspace.list', 'workspace.open', 'terminal.focus', 'workspace.list', 'workspace.open',
    ])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('#13 AC-1, AC-5: in demo mode navigate answers none and asks the host nothing; a bad target is invalid_params', async () => {
  fresh()
  const host = mockHost({ settings: { demoData: true } })
  const worker = await mountWorker(main, { host })
  try {
    const { snapshot } = (await worker.request('snapshot.get')) as { snapshot: Snapshot }
    for (const target of [{ kind: 'bot', botId: snapshot.bots[0].id }, { kind: 'agent', key: snapshot.agents[0].key }]) {
      assert.deepEqual(await worker.request('navigate', { target }), { how: 'none' })
    }
    const rejected: unknown[] = [
      {}, { target: { kind: 'bot', botId: 'hub' } }, { target: { kind: 'agent', key: '/demo/hub' } },
      { target: { kind: 'bot', botId: BOT_1, path: '/demo/hub' } }, { target: { kind: 'terminal', terminalId: 'agent-1' } },
      JSON.parse(`{"target":{"kind":"bot","botId":"${BOT_1}","__proto__":{"x":1}}}`),
    ]
    for (const input of rejected) await assert.rejects(worker.request('navigate', input as never), isInvalidParams)
    assert.deepEqual(navigationCalls(host), [])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('#16 AC-4: the Snapshot has avatar keys only, and avatar.get answers the pictures', async () => {
  const [first, second] = rawInputFromFixture(hub as DemoFixture).bots!.data!.bots.map((b) => b.id)
  const picture = 'data:image/svg+xml;base64,PHN2Zy8+'
  const avatars = createFakeAvatars({ [first]: { avatarKey: 'mascot:A1' }, [second]: { avatarKey: null, fallback: '🦊' } }, { 'mascot:A1': picture })
  const { worker, host, snapshot } = await mountLive({}, () => avatars)
  try {
    assert.deepEqual(snapshot.bots.slice(0, 3).map((b) => [b.avatarKey, b.fallback]), [['mascot:A1', 'H'], [null, '🦊'], [null, 'B']])
    assert.deepEqual(await worker.request('avatar.get', { keys: ['mascot:A1', 'mascot:B1'] }), { avatars: { 'mascot:A1': picture, 'mascot:B1': null } })
    assert.ok(!JSON.stringify([await worker.request('snapshot.get'), worker.posts]).includes('data:image/'))
    assert.deepEqual([worker.refusals, host.refusals], [[], []])
  } finally {
    await worker.deactivate()
  }
})

test('#16 AC-5: without Orca or any bot folder on the disk, every bot shows a letter and every picture is null', async () => {
  const { worker, host, snapshot } = await mountLive({}, ({ platform }) => createAvatarsStore({ platform, mascotDirs: ['/demo/no-such-orca'] }))
  try {
    assert.deepEqual(snapshot.bots.map((b) => [b.avatarKey, b.fallback]), [[null, 'H'], [null, 'B'], [null, 'B'], [null, 'B'], [null, 'B'], [null, 'B']])
    const upload = `upload:${snapshot.bots[0].id}:v1`
    assert.deepEqual(await worker.request('avatar.get', { keys: ['mascot:A1', upload] }), { avatars: { 'mascot:A1': null, [upload]: null } })
    assert.deepEqual([worker.refusals, host.refusals], [[], []])
  } finally {
    await worker.deactivate()
  }
})

test('#16 AC-5: avatar.get takes at most 8 keys of known shape, and in demo mode answers null without reading the disk', async () => {
  const avatars = createFakeAvatars({}, { 'mascot:A1': 'data:image/svg+xml;base64,PHN2Zy8+' })
  fresh()
  main.setWorkerDeps({ clock, reader: failingReader, avatars: () => avatars })
  const worker = await mountWorker(main, { host: mockHost({ settings: { demoData: true } }) })
  try {
    assert.deepEqual(await worker.request('avatar.get', { keys: ['mascot:A1'] }), { avatars: { 'mascot:A1': null } })
    const rejected: unknown[] = [
      {}, { keys: 'mascot:A1' }, { keys: Array(9).fill('mascot:A1') }, { keys: ['mascot:a1'] }, { keys: ['../avatar.png'] },
      { keys: ['upload:hub:v1'] }, { keys: [], path: '/demo/hub' }, JSON.parse('{"keys":[],"__proto__":{"x":1}}'),
    ]
    for (const input of rejected) await assert.rejects(worker.request('avatar.get', input as never), isInvalidParams)
    assert.deepEqual([avatars.synced, avatars.asked], [[], []])
  } finally {
    await worker.deactivate()
  }
})

test('#9 AC-4: item.history reads one item only when asked, and refuses an item of another bot', async () => {
  const { worker, host, snapshot, clock, reader } = await mountLive({})
  try {
    const shows = () => reader.calls.filter((c) => c.query.kind === 'bot.item.show').map((c) => c.query)
    assert.deepEqual(shows(), [])
    await clock.advance(10 * MINUTE + 15 * SECOND)
    const [first, second] = snapshot.bots
    const answer = (await worker.request('item.history', { botId: first.id, number: 1 })) as ItemHistoryAnswer
    assert.deepEqual(answer.events.map((e) => [e.id, e.kind, e.actor]), [['ev_1_1', 'made', first.name], ['ev_1_2', 'status', first.name]])
    assert.equal(answer.more, false)
    assert.deepEqual(shows(), [{ kind: 'bot.item.show', item: '1' }])
    await assert.rejects(worker.request('item.history', { botId: second.id, number: 1 }), isInvalidParams)
    assert.deepEqual([worker.refusals, host.refusals], [[], []])
  } finally {
    await worker.deactivate()
  }
})

test('#9 AC-4: in demo mode item.history answers from the demo without reading, and bad input is invalid_params', async () => {
  fresh()
  const worker = await mountWorker(main, { host: mockHost({ settings: { demoData: true } }) })
  try {
    const botId = rawInputFromFixture(hub as DemoFixture).bots!.data!.bots[0].id
    const answer = (await worker.request('item.history', { botId, number: 1 })) as ItemHistoryAnswer
    assert.deepEqual(answer.events.map((e) => e.id), ['ev_1_1', 'ev_1_2'])
    assert.deepEqual(await worker.request('item.history', { botId, number: 2 }), { events: [], more: false })
    for (const input of [{}, { botId, number: 0 }, { botId: 'hub', number: 1 }, { botId, number: 1, extra: 1 }]) {
      await assert.rejects(worker.request('item.history', input as never), isInvalidParams)
    }
    assert.deepEqual(dataReads(), [])
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('#20 AC-1: by default, and with demo data, no notification is shown though a decision is stale', async () => {
  const quiet: Record<string, boolean>[] = [{}, { notifyStaleDecisions: true, demoData: true }]
  for (const settings of quiet) {
    const { worker, host, snapshot } = await mountLive({}, undefined, settings)
    try {
      assert.ok(snapshot.signals.some((s) => s.kind === 'stale-needs-you'))
      assert.deepEqual(host.callsOf('notifications.show'), [])
      assert.ok(!('notify.v1' in host.data().storage))
    } finally {
      await worker.deactivate()
    }
  }
})

test('#20 AC-2, AC-3: turned on, one notification is shown through the allowed host call, and its key is kept', async () => {
  const { worker, host, snapshot } = await mountLive({}, undefined, { notifyStaleDecisions: true })
  try {
    assert.deepEqual(host.callsOf('notifications.show'), [{ title: '봇 보드', body: 'hub의 결정이 30분 넘게 기다리고 있습니다' }])
    const item = snapshot.items.find((i) => i.status === 'needs_you')!
    const { schema, sent } = host.data().storage['notify.v1'] as { schema: number; sent: Record<string, number> }
    assert.deepEqual([schema, Object.keys(sent)], [1, [`${item.uid}:${item.question!.eventId}`]])
    assert.deepEqual([worker.refusals, host.refusals], [[], []])
  } finally {
    await worker.deactivate()
  }
})
