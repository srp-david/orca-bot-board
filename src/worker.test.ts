// Runs src/worker.ts's activate(orca) over Orca's mock host (orca plugin test).
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import { LAYOUT_ERROR_CODES, LAYOUT_SCHEMA, type Layout } from './board/layout.ts'
import { LAYOUT_BACKUP_KEY, LAYOUT_STORAGE_KEY } from './board/layout-store.ts'
import * as main from './worker'

const BOT_1 = '00000000-0000-4000-8000-000000000001'
const BOT_2 = '00000000-0000-4000-8000-000000000002'

test('the worker activates and deactivates without asking the host for anything', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(worker.posts, [])
  assert.deepEqual(host.data().storage, {})
  await worker.deactivate()
  assert.deepEqual(host.calls, [])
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
    assert.deepEqual(worker.posts, [{ event: 'layout.changed', payload: { rev: 1 } }])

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
    assert.equal(worker.posts.length, 1)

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
    assert.deepEqual(worker.posts, [])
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
    assert.deepEqual(worker.posts, [])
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
