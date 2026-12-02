import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import {
  createLayoutStore,
  LAYOUT_BACKUP_KEY,
  LAYOUT_STORAGE_KEY,
  SAVE_DEBOUNCE_MS,
  type LayoutClock,
  type LayoutStorage,
  type LayoutStore,
  type SaveState,
} from '../src/board/layout-store.ts'
import {
  BOT_EXPIRE_MS,
  LAYOUT_ERROR_CODES,
  LAYOUT_SCHEMA,
  resolveBoard,
  type InferredGraph,
  type Layout,
} from '../src/board/layout.ts'

const BOT_1 = '00000000-0000-4000-8000-000000000001'
const BOT_2 = '00000000-0000-4000-8000-000000000002'
// 30 days in ms, written independently of the product constant
const THIRTY_DAYS_MS = 2_592_000_000

function makeFakeStorage(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  const ops: { kind: 'get' | 'set' | 'delete'; key: string }[] = []
  const storage: LayoutStorage = {
    async get(key) {
      ops.push({ kind: 'get', key })
      const val = data.get(key)
      return val === undefined ? null : structuredClone(val)
    },
    async set(key, value) {
      ops.push({ kind: 'set', key })
      data.set(key, structuredClone(value))
    },
    async delete(key) {
      ops.push({ kind: 'delete', key })
      data.delete(key)
    },
  }
  return { storage, data, ops }
}

function makeFakeClock(start = 1_790_000_000_000) {
  let now = start
  let nextId = 1
  const timers = new Map<number, { due: number; fn: () => void }>()

  const clock: LayoutClock = {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId++
      timers.set(id, { due: now + ms, fn })
      return id
    },
    clearTimeout(handle) {
      timers.delete(handle as number)
    },
  }

  async function advance(ms: number): Promise<void> {
    now += ms
    const ready = [...timers.entries()]
      .filter(([, t]) => t.due <= now)
      .sort((a, b) => a[1].due - b[1].due)
    for (const [id, t] of ready) {
      timers.delete(id)
      t.fn()
      // Let microtasks from async storage writes settle
      await Promise.resolve()
      await Promise.resolve()
    }
  }

  return { clock, advance, pendingTimers: () => timers.size }
}

/** Makes every storage call of `kind` wait until the test releases it, in call order. */
function holdCalls(storage: LayoutStorage, kind: 'get' | 'set' | 'delete') {
  const held: PromiseWithResolvers<void>[] = []
  const real = storage[kind].bind(storage) as (...args: unknown[]) => Promise<unknown>
  ;(storage as Record<string, unknown>)[kind] = async (...args: unknown[]) => {
    const gate = Promise.withResolvers<void>()
    held.push(gate)
    await gate.promise
    return real(...args)
  }
  return {
    held,
    /** Releases held calls one by one (each after a macrotask) until `until` settles. */
    async pump(until: Promise<unknown>): Promise<void> {
      let settled = false
      void until.then(
        () => (settled = true),
        () => (settled = true),
      )
      while (!settled) {
        await tick()
        held.shift()?.resolve()
      }
    },
  }
}

const groupNames = (layout: Layout | undefined) => (layout?.groups ?? []).map((g) => g.name)

const GRAPH: InferredGraph = {
  bots: [BOT_1, BOT_2],
  parent: { [BOT_1]: null, [BOT_2]: BOT_1 },
  edges: [],
}

const CTX = { knownBotIds: [BOT_1, BOT_2], graph: GRAPH }

test('AC-4: rejects baseRev conflict without mutating storage and coalesces saves over 1 second', async () => {
  const fake = makeFakeStorage()
  const { clock, advance, pendingTimers } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })

  const changedRevs: number[] = []
  const unsubscribe = store.onChange((layout: Layout) => {
    changedRevs.push(layout.rev)
  })

  const initial = await store.load()
  assert.equal(initial.rev, 0)
  assert.equal(initial.mode, 'auto')

  // Wrong baseRev -> conflict, no save, no onChange
  const conflict = await store.apply(99, { kind: 'groupCreate', name: 'Ops' }, CTX)
  assert.deepEqual(conflict, { ok: false, reason: 'conflict' })
  assert.deepEqual(changedRevs, [])
  assert.equal(pendingTimers(), 0)
  assert.equal(fake.ops.filter((o) => o.kind === 'set').length, 0)

  // Three valid edits within 1 second -> rev increments 1, 2, 3, saved once after 1000ms
  const r1 = await store.apply(0, { kind: 'groupCreate', name: 'Ops' }, CTX)
  assert.equal(r1.ok, true)
  assert.equal(r1.layout.rev, 1)

  await advance(400)
  assert.equal(fake.ops.filter((o) => o.kind === 'set').length, 0, 'not written before 1s')

  const r2 = await store.apply(1, { kind: 'setGroup', botId: BOT_1, groupId: 'g-1' }, CTX)
  assert.equal(r2.ok, true)
  assert.equal(r2.layout.rev, 2)

  await advance(599)
  assert.equal(fake.ops.filter((o) => o.kind === 'set').length, 0, 'still not written at 999ms')

  // Stale baseRev after rev 2 -> conflict, stored value unchanged
  const stale = await store.apply(1, { kind: 'setLocked', locked: false }, CTX)
  assert.deepEqual(stale, { ok: false, reason: 'conflict' })

  const r3 = await store.apply(2, { kind: 'setLocked', locked: false }, CTX)
  assert.equal(r3.ok, true)
  assert.equal(r3.layout.rev, 3)

  // Advancing 1ms hits 1000ms -> exactly ONE storage.set with rev 3
  await advance(1)
  const sets = fake.ops.filter((o) => o.kind === 'set')
  assert.equal(sets.length, 1)
  assert.equal(sets[0].key, LAYOUT_STORAGE_KEY)
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 3)
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).locked, false)
  assert.deepEqual(changedRevs, [1, 2, 3])
  assert.equal(SAVE_DEBOUNCE_MS, 1000)

  unsubscribe()
  store.dispose()
})

test('AC-5: reset backs up to layout.backup.v1 and restoreBackup restores exactly once', async () => {
  const fake = makeFakeStorage()
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })

  await store.load()
  const g1 = await store.apply(0, { kind: 'groupCreate', name: 'Ops' }, CTX)
  assert.equal(g1.ok, true)
  const m1 = await store.apply(1, { kind: 'setGroup', botId: BOT_1, groupId: 'g-1' }, CTX)
  assert.equal(m1.ok, true)

  // Reset -> auto, empty bots/groups; previous manual state backed up
  const reset = await store.apply(2, { kind: 'reset' }, CTX)
  assert.equal(reset.ok, true)
  assert.equal(reset.layout.mode, 'auto')
  assert.deepEqual(reset.layout.bots, {})
  assert.deepEqual(reset.layout.groups, [])
  assert.equal(reset.layout.rev, 3)

  await advance(SAVE_DEBOUNCE_MS)
  const storedBackup = fake.data.get(LAYOUT_BACKUP_KEY) as Layout
  assert.ok(storedBackup, 'backup persisted under layout.backup.v1')
  assert.equal(storedBackup.mode, 'manual')
  assert.equal(storedBackup.groups.length, 1)
  assert.equal(storedBackup.bots[BOT_1].group, 'g-1')

  // Simulate restart with a fresh store reading from the same storage
  store.dispose()
  const restarted = createLayoutStore({ storage: fake.storage, clock })
  const loaded = await restarted.load()
  assert.equal(loaded.mode, 'auto')
  assert.equal(loaded.rev, 3)

  // Restore once -> succeeds with monotonically increasing rev and original manual layout
  const restored = await restarted.apply(3, { kind: 'restoreBackup' }, CTX)
  assert.equal(restored.ok, true)
  assert.equal(restored.layout.rev, 4)
  assert.equal(restored.layout.mode, 'manual')
  assert.equal(restored.layout.groups[0].name, 'Ops')
  assert.equal(restored.layout.bots[BOT_1].group, 'g-1')

  await advance(SAVE_DEBOUNCE_MS)
  assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), false, 'backup deleted after single restore')

  // Second restore must be rejected
  const second = await restarted.apply(4, { kind: 'restoreBackup' }, CTX)
  assert.deepEqual(second, { ok: false, reason: LAYOUT_ERROR_CODES.no_backup })

  restarted.dispose()
})

test('AC-6: newer unknown schema is read-only, shows auto layout, and never overwrites storage', async () => {
  const futurePayload = {
    schema: LAYOUT_SCHEMA + 5,
    rev: 7,
    updatedAt: 1_790_000_000_000,
    mode: 'manual',
    locked: false,
    groups: [{ id: 'g-1', name: 'Future', collapsed: false }],
    bots: {},
    futureField: 'must-stay-untouched',
  }
  const fake = makeFakeStorage({ [LAYOUT_STORAGE_KEY]: futurePayload })
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })

  const loaded = await store.load()
  assert.equal(store.isReadOnly(), true)
  assert.equal(loaded.schema, LAYOUT_SCHEMA + 5)

  // resolveBoard shows auto layout as readOnly
  const view = resolveBoard(GRAPH, loaded, clock.now())
  assert.equal(view.readOnly, true)
  assert.equal(view.mode, 'auto')
  assert.deepEqual(view.groups, [])

  // Wrong baseRev still reports conflict before semantic read_only check
  const wrongRev = await store.apply(0, { kind: 'setLocked', locked: true }, CTX)
  assert.deepEqual(wrongRev, { ok: false, reason: 'conflict' })

  // Matching baseRev reports read_only and never writes to storage
  const rejected = await store.apply(loaded.rev, { kind: 'groupCreate', name: 'Ops' }, CTX)
  assert.deepEqual(rejected, { ok: false, reason: LAYOUT_ERROR_CODES.read_only })

  // touch is also a no-op in read-only mode
  await store.touch([BOT_1], clock.now() + BOT_EXPIRE_MS * 2)
  await advance(SAVE_DEBOUNCE_MS * 2)

  assert.equal(fake.ops.filter((o) => o.kind === 'set' || o.kind === 'delete').length, 0)
  assert.deepEqual(fake.data.get(LAYOUT_STORAGE_KEY), futurePayload)

  // Same schema (1) loads normally as writable
  const v1Payload: Layout = {
    schema: LAYOUT_SCHEMA,
    rev: 2,
    updatedAt: 1_790_000_000_000,
    mode: 'manual',
    locked: true,
    groups: [{ id: 'g-1', name: 'V1', collapsed: false }],
    bots: {
      [BOT_1]: { parent: null, group: 'g-1', order: 0, lastSeenAt: 1_790_000_000_000 },
    },
  }
  const fakeV1 = makeFakeStorage({ [LAYOUT_STORAGE_KEY]: v1Payload })
  const v1Store = createLayoutStore({ storage: fakeV1.storage, clock })
  const v1Loaded = await v1Store.load()
  assert.equal(v1Store.isReadOnly(), false)
  assert.equal(v1Loaded.rev, 2)
  assert.equal(v1Loaded.groups[0].name, 'V1')

  store.dispose()
  v1Store.dispose()
})

test('AC-3 (store): touch updates lastSeenAt silently and prunes bots missing more than 30 days', async () => {
  const start = 1_790_000_000_000
  const fake = makeFakeStorage()
  const { clock, advance } = makeFakeClock(start)
  const store = createLayoutStore({ storage: fake.storage, clock })

  const changedRevs: number[] = []
  store.onChange((l) => changedRevs.push(l.rev))

  await store.load()
  await store.apply(0, { kind: 'groupCreate', name: 'Ops' }, CTX)
  await store.apply(1, { kind: 'setGroup', botId: BOT_1, groupId: 'g-1' }, CTX)
  // BOT_2 is child of BOT_1; flush initial edits
  await advance(SAVE_DEBOUNCE_MS)
  assert.deepEqual(changedRevs, [1, 2])

  // Day 15: BOT_1 absent, BOT_2 present -> lastSeenAt updated, NO rev bump, NO onChange
  const day15 = start + 15 * 24 * 60 * 60 * 1000
  await store.touch([BOT_2], day15)
  const afterDay15 = await store.load()
  assert.equal(afterDay15.rev, 2, 'rev unchanged when only lastSeenAt updates')
  assert.equal(afterDay15.bots[BOT_2].lastSeenAt, day15)
  assert.ok(Object.hasOwn(afterDay15.bots, BOT_1), 'BOT_1 preserved before 30 days')
  assert.deepEqual(changedRevs, [1, 2], 'no onChange when layout structure did not change')

  // Exactly 30 days absent: BOT_1 still kept
  await store.touch([BOT_2], start + THIRTY_DAYS_MS)
  assert.ok(Object.hasOwn((await store.load()).bots, BOT_1), 'BOT_1 kept at exactly 30 days')
  assert.equal((await store.load()).rev, 2)

  // 30 days + 1ms: BOT_1 still absent -> BOT_1 pruned, BOT_2 promoted to root of g-1 in storage
  const day30 = start + THIRTY_DAYS_MS + 1
  await store.touch([BOT_2], day30)
  await advance(SAVE_DEBOUNCE_MS)
  const afterDay30 = await store.load()
  assert.equal(Object.hasOwn(afterDay30.bots, BOT_1), false)
  assert.equal(afterDay30.bots[BOT_2].parent, null)
  assert.equal(afterDay30.bots[BOT_2].group, 'g-1')
  assert.equal(afterDay30.rev, 3, 'rev increments when pruned bots alter layout structure')
  assert.deepEqual(changedRevs, [1, 2, 3])
  assert.equal(
    Object.hasOwn((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).bots, BOT_1),
    false,
  )

  store.dispose()
})


test('AC-4: two edits with the same baseRev during the first load: one succeeds, the other conflicts', async () => {
  const fake = makeFakeStorage()
  const { clock } = makeFakeClock()
  const reads = holdCalls(fake.storage, 'get')
  const store = createLayoutStore({ storage: fake.storage, clock })

  const a = store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)
  const b = store.apply(0, { kind: 'groupCreate', name: 'B' }, CTX)
  await reads.pump(Promise.all([a, b]))
  const results = [await a, await b]

  const winners = results.filter((r) => r.ok)
  assert.equal(winners.length, 1, 'exactly one edit succeeds')
  assert.deepEqual(results.filter((r) => !r.ok), [{ ok: false, reason: 'conflict' }])
  const winner = winners[0]
  assert.equal(winner.ok && winner.layout.rev, 1)

  await store.flush()
  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 1)
  assert.deepEqual(groupNames(stored), groupNames(winner.ok ? winner.layout : undefined))
  store.dispose()
})

test('AC-4: overlapping saves never move the stored rev backwards and flush waits for follow-up writes', async () => {
  const fake = makeFakeStorage()
  const { clock } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })
  await store.load()
  assert.equal((await store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)).ok, true)
  await store.flush()
  assert.equal((await store.apply(1, { kind: 'reset' }, CTX)).ok, true)

  // Record every main-key write and hold the first write (the reset's backup) until released
  const mainRevs: number[] = []
  const realSet = fake.storage.set.bind(fake.storage)
  fake.storage.set = async (key, value) => {
    if (key === LAYOUT_STORAGE_KEY) mainRevs.push((value as Layout).rev)
    await realSet(key, value)
  }
  const writes = holdCalls(fake.storage, 'set')

  const first = store.flush()
  await tick()
  assert.equal(writes.held.length, 1, 'first save is in progress')

  const b = await store.apply(2, { kind: 'groupCreate', name: 'B' }, CTX)
  assert.equal(b.ok && b.layout.rev, 3)
  let secondDone = false
  const second = store.flush().then(() => (secondDone = true))
  await tick()
  assert.equal(secondDone, false, 'flush waits for the write in progress')

  await writes.pump(Promise.all([first, second]))
  await Promise.all([first, second])

  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 3, 'latest rev is on disk after both flushes')
  assert.deepEqual(groupNames(stored), ['B'])
  assert.equal((await store.load()).rev, 3)
  for (let i = 1; i < mainRevs.length; i++) {
    assert.ok(mainRevs[i] >= mainRevs[i - 1], `main key rev never goes back: ${mainRevs.join(',')}`)
  }
  store.dispose()
})

/** Storage holding a manual layout (rev 1, group A) that was then reset (rev 2) and saved. */
async function storageAfterReset() {
  const fake = makeFakeStorage()
  const { clock } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })
  await store.load()
  assert.equal((await store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)).ok, true)
  assert.equal((await store.apply(1, { kind: 'reset' }, CTX)).ok, true)
  await store.flush()
  store.dispose()
  return { fake, clock }
}

test('AC-5: of two concurrent restoreBackup requests only one succeeds', async () => {
  const { fake, clock } = await storageAfterReset()
  const store = createLayoutStore({ storage: fake.storage, clock })
  const reads = holdCalls(fake.storage, 'get')

  const first = store.apply(2, { kind: 'restoreBackup' }, CTX)
  const second = store.apply(2, { kind: 'restoreBackup' }, CTX)
  await reads.pump(Promise.all([first, second]))
  const results = [await first, await second]

  const restored = results.filter((r) => r.ok)
  assert.equal(restored.length, 1, 'exactly one restore succeeds')
  assert.deepEqual(groupNames(restored[0].ok ? restored[0].layout : undefined), ['A'])
  assert.deepEqual(results.filter((r) => !r.ok), [{ ok: false, reason: 'conflict' }])

  // A later request at the new rev finds no backup either
  const again = await store.apply(3, { kind: 'restoreBackup' }, CTX)
  assert.deepEqual(again, { ok: false, reason: LAYOUT_ERROR_CODES.no_backup })
  await store.flush()
  assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), false)
  store.dispose()
})

test('AC-5: a restored backup whose delete failed is not restored again after restart', async () => {
  const { fake, clock } = await storageAfterReset()
  const store = createLayoutStore({ storage: fake.storage, clock })

  const realDelete = fake.storage.delete.bind(fake.storage)
  let failNextDelete = true
  fake.storage.delete = async (key) => {
    if (failNextDelete) {
      failNextDelete = false
      throw new Error('temporary failure')
    }
    await realDelete(key)
  }

  const restored = await store.apply(2, { kind: 'restoreBackup' }, CTX)
  assert.equal(restored.ok && restored.layout.rev, 3)
  await assert.rejects(store.flush(), /temporary failure/)
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 3, 'main key saved first')
  assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), true, 'backup left behind by the failed delete')
  store.dispose()

  // Restart: the leftover backup counts as consumed
  const restarted = createLayoutStore({ storage: fake.storage, clock })
  const loaded = await restarted.load()
  assert.equal(loaded.rev, 3)
  assert.deepEqual(groupNames(loaded), ['A'])
  const second = await restarted.apply(3, { kind: 'restoreBackup' }, CTX)
  assert.deepEqual(second, { ok: false, reason: LAYOUT_ERROR_CODES.no_backup })
  await restarted.flush()
  assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), false, 'consumed backup removed')
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 3, 'stored layout unchanged')
  restarted.dispose()
})

test('AC-5: restore works right after reset (lastSeenAt-only touch keeps it) but not after another edit', async () => {
  const { fake, clock } = await storageAfterReset()

  // reset -> touch that only refreshes lastSeenAt -> restore succeeds
  const touched = createLayoutStore({ storage: fake.storage, clock })
  await touched.touch([BOT_1, BOT_2], clock.now() + 1000)
  assert.equal((await touched.load()).rev, 2, 'touch without structural change keeps rev')
  const ok = await touched.apply(2, { kind: 'restoreBackup' }, CTX)
  assert.equal(ok.ok, true)
  assert.deepEqual(groupNames(ok.ok ? ok.layout : undefined), ['A'])
  touched.dispose()

  // reset -> any edit that raises rev -> restore is no longer offered, also after restart
  const { fake: fake2, clock: clock2 } = await storageAfterReset()
  const edited = createLayoutStore({ storage: fake2.storage, clock: clock2 })
  assert.equal((await edited.apply(2, { kind: 'setLocked', locked: false }, CTX)).ok, true)
  assert.deepEqual(await edited.apply(3, { kind: 'restoreBackup' }, CTX), {
    ok: false,
    reason: LAYOUT_ERROR_CODES.no_backup,
  })
  await edited.flush()
  edited.dispose()
  const reopened = createLayoutStore({ storage: fake2.storage, clock: clock2 })
  assert.deepEqual(await reopened.apply(3, { kind: 'restoreBackup' }, CTX), {
    ok: false,
    reason: LAYOUT_ERROR_CODES.no_backup,
  })
  reopened.dispose()
})

/** Makes `storage.set(key)` throw while `fail.on` is true; the key keeps its previous value. */
function failSets(storage: LayoutStorage, key: string) {
  const realSet = storage.set.bind(storage)
  const fail = { on: false }
  storage.set = async (k, value) => {
    if (k === key && fail.on) throw new Error(`${k} offline`)
    await realSet(k, value)
  }
  return fail
}

/** Group A saved, group B added, then reset; the shutdown save of the main key fails. */
async function storageAfterResetWhoseMainSaveFailed() {
  const fake = makeFakeStorage()
  const { clock } = makeFakeClock()
  const failMain = failSets(fake.storage, LAYOUT_STORAGE_KEY)
  const store = createLayoutStore({ storage: fake.storage, clock })
  assert.equal((await store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)).ok, true)
  await store.flush()
  assert.equal((await store.apply(1, { kind: 'groupCreate', name: 'B' }, CTX)).ok, true)
  assert.equal((await store.apply(2, { kind: 'reset' }, CTX)).ok, true)
  failMain.on = true
  await assert.rejects(store.close(), /offline/)
  failMain.on = false
  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 1, 'the reset never reached the main key')
  assert.deepEqual(groupNames(stored), ['A'])
  return { fake, clock }
}

test('AC-5: a reset whose main key save failed cannot later overwrite a saved edit', async () => {
  const { fake, clock } = await storageAfterResetWhoseMainSaveFailed()

  const restarted = createLayoutStore({ storage: fake.storage, clock })
  const edit = await restarted.apply(1, { kind: 'groupCreate', name: 'C' }, CTX)
  assert.equal(edit.ok && edit.layout.rev, 2)
  await restarted.flush()

  const restore = await restarted.apply(2, { kind: 'restoreBackup' }, CTX)
  assert.deepEqual(restore, { ok: false, reason: LAYOUT_ERROR_CODES.no_backup })
  await restarted.close()
  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 2)
  assert.deepEqual(groupNames(stored), ['A', 'C'], 'edit C kept')
})

test('AC-5: after a failed reset save, edits saved across another restart still block restore', async () => {
  const { fake, clock } = await storageAfterResetWhoseMainSaveFailed()

  const restarted = createLayoutStore({ storage: fake.storage, clock })
  assert.equal((await restarted.apply(1, { kind: 'groupCreate', name: 'C' }, CTX)).ok, true)
  await restarted.flush()
  assert.equal((await restarted.apply(2, { kind: 'groupCreate', name: 'D' }, CTX)).ok, true)
  await restarted.close()

  const reopened = createLayoutStore({ storage: fake.storage, clock })
  const restore = await reopened.apply(3, { kind: 'restoreBackup' }, CTX)
  assert.deepEqual(restore, { ok: false, reason: LAYOUT_ERROR_CODES.no_backup })
  await reopened.close()
  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 3)
  assert.deepEqual(groupNames(stored), ['A', 'C', 'D'], 'edits C and D kept')
})

test('AC-5: when the main key of a reset is saved but its backup is not, restore is gone', async () => {
  // An older live backup (group A) is on disk from an earlier reset.
  const { fake, clock } = await storageAfterReset()
  const failBackup = failSets(fake.storage, LAYOUT_BACKUP_KEY)

  const store = createLayoutStore({ storage: fake.storage, clock })
  assert.equal((await store.apply(2, { kind: 'groupCreate', name: 'B' }, CTX)).ok, true)
  assert.equal((await store.apply(3, { kind: 'reset' }, CTX)).ok, true)
  failBackup.on = true
  await assert.rejects(store.flush(), /offline/)
  failBackup.on = false

  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 4, 'reset saved to the main key')
  assert.equal(stored.mode, 'auto')
  assert.deepEqual(groupNames(stored), [])
  assert.deepEqual(await store.apply(4, { kind: 'restoreBackup' }, CTX), {
    ok: false,
    reason: LAYOUT_ERROR_CODES.no_backup,
  })
  await store.close()

  const restarted = createLayoutStore({ storage: fake.storage, clock })
  assert.deepEqual(await restarted.apply(4, { kind: 'restoreBackup' }, CTX), {
    ok: false,
    reason: LAYOUT_ERROR_CODES.no_backup,
  })
  await restarted.close()
  const after = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(after.rev, 4, 'stored reset layout unchanged')
  assert.deepEqual(groupNames(after), [])
})

/** Makes backup-key sets wait for `release`, then fail when `fail.on` is set. */
function holdBackupSets(storage: LayoutStorage) {
  const realSet = storage.set.bind(storage)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  storage.set = async (key, value) => {
    if (key === LAYOUT_BACKUP_KEY) {
      started.resolve()
      await release.promise
      throw new Error(`${key} offline`)
    }
    await realSet(key, value)
  }
  return { started: started.promise, release: () => release.resolve() }
}

test('AC-4: a failed reset backup does not stop saving an edit accepted after it; close reports it', async () => {
  const fake = makeFakeStorage()
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })
  assert.equal((await store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)).ok, true)
  assert.equal((await store.apply(1, { kind: 'reset' }, CTX)).ok, true)
  const backupSets = holdBackupSets(fake.storage)

  // The 1 s auto save writes the reset (rev 2) to the main key, then waits on the backup
  await advance(SAVE_DEBOUNCE_MS)
  await backupSets.started
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 2)

  const c = await store.apply(2, { kind: 'groupCreate', name: 'C' }, CTX)
  assert.equal(c.ok && c.layout.rev, 3)
  const closing = store.close()
  await tick()
  backupSets.release()
  await assert.rejects(closing, /layout\.backup\.v1 offline/)

  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 3, 'the accepted edit C reached the main key')
  assert.deepEqual(groupNames(stored), ['C'])
  assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), false)

  const reopened = createLayoutStore({ storage: fake.storage, clock })
  assert.equal((await reopened.load()).rev, 3)
  assert.deepEqual(await reopened.apply(3, { kind: 'restoreBackup' }, CTX), {
    ok: false,
    reason: LAYOUT_ERROR_CODES.no_backup,
  })
  await reopened.close()
})

for (const method of ['flush', 'close'] as const) {
  test(`AC-5: a backup that failed in the auto save rejects the next ${method}() once`, async () => {
    const fake = makeFakeStorage()
    const { clock, advance } = makeFakeClock()
    const store = createLayoutStore({ storage: fake.storage, clock })
    assert.equal((await store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)).ok, true)
    await store.flush()
    assert.equal((await store.apply(1, { kind: 'reset' }, CTX)).ok, true)
    const failBackup = failSets(fake.storage, LAYOUT_BACKUP_KEY)
    failBackup.on = true

    await advance(SAVE_DEBOUNCE_MS)
    await tick()
    const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
    assert.equal(stored.rev, 2, 'the auto save wrote the reset')
    assert.equal(stored.mode, 'auto')
    assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), false)
    assert.deepEqual(await store.apply(2, { kind: 'restoreBackup' }, CTX), {
      ok: false,
      reason: LAYOUT_ERROR_CODES.no_backup,
    })

    await assert.rejects(store[method](), /layout\.backup\.v1 offline/)
    // Reported once: the next explicit call does not throw the same error again
    await store.flush()
    if (method === 'flush') await store.close()
  })
}

test('AC-5: a failed backup delete after restore does not stop saving an edit accepted after it', async () => {
  const { fake } = await storageAfterReset()
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })
  const restored = await store.apply(2, { kind: 'restoreBackup' }, CTX)
  assert.equal(restored.ok && restored.layout.rev, 3)

  const realDelete = fake.storage.delete.bind(fake.storage)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let failing = true
  fake.storage.delete = async (key) => {
    if (failing) {
      started.resolve()
      await release.promise
      throw new Error(`${key} offline`)
    }
    await realDelete(key)
  }

  // The auto save writes the restored layout (rev 3), then waits on the backup delete
  await advance(SAVE_DEBOUNCE_MS)
  await started.promise
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 3)

  const d = await store.apply(3, { kind: 'groupCreate', name: 'D' }, CTX)
  assert.equal(d.ok && d.layout.rev, 4)
  const closing = store.close()
  await tick()
  release.resolve()
  await assert.rejects(closing, /layout\.backup\.v1 offline/)

  const stored = fake.data.get(LAYOUT_STORAGE_KEY) as Layout
  assert.equal(stored.rev, 4, 'the accepted edit D reached the main key')
  assert.deepEqual(groupNames(stored), ['A', 'D'])

  failing = false
  const reopened = createLayoutStore({ storage: fake.storage, clock })
  assert.deepEqual(await reopened.apply(4, { kind: 'restoreBackup' }, CTX), {
    ok: false,
    reason: LAYOUT_ERROR_CODES.no_backup,
  })
  await reopened.close()
  assert.deepEqual(groupNames(fake.data.get(LAYOUT_STORAGE_KEY) as Layout), ['A', 'D'])
})

/** Matches an AggregateError whose `errors` messages match `patterns`, in order. */
function aggregateOf(...patterns: RegExp[]) {
  return (err: unknown): boolean => {
    assert.ok(err instanceof AggregateError, `expected AggregateError, got ${String(err)}`)
    assert.equal(err.errors.length, patterns.length, `errors: ${err.errors.map(String).join(', ')}`)
    patterns.forEach((p, i) => assert.match(String((err.errors[i] as Error).message), p))
    return true
  }
}

/** Makes every backup-key set fail with a numbered error: backup-1, backup-2, ... */
function failBackupSetsNumbered(storage: LayoutStorage) {
  const realSet = storage.set.bind(storage)
  let failures = 0
  storage.set = async (key, value) => {
    if (key === LAYOUT_BACKUP_KEY) throw new Error(`backup-${++failures}`)
    await realSet(key, value)
  }
}

test('AC-5: backups lost in two separate auto saves both reach the next flush, once', async () => {
  const fake = makeFakeStorage()
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })
  failBackupSetsNumbered(fake.storage)

  assert.equal((await store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)).ok, true)
  assert.equal((await store.apply(1, { kind: 'reset' }, CTX)).ok, true)
  await advance(SAVE_DEBOUNCE_MS)
  await tick()
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 2, 'first auto save wrote the reset')

  assert.equal((await store.apply(2, { kind: 'groupCreate', name: 'C' }, CTX)).ok, true)
  assert.equal((await store.apply(3, { kind: 'reset' }, CTX)).ok, true)
  await advance(SAVE_DEBOUNCE_MS)
  await tick()
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 4, 'second auto save wrote the reset')

  await assert.rejects(store.flush(), aggregateOf(/^backup-1$/, /^backup-2$/))
  // Each error is reported once: the next explicit calls succeed
  await store.flush()
  await store.close()
})

test('AC-5: a backup delete that failed in the auto save reaches the next flush even if the retry works', async () => {
  const { fake } = await storageAfterReset()
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })
  const realDelete = fake.storage.delete.bind(fake.storage)
  let failNextDelete = true
  fake.storage.delete = async (key) => {
    if (failNextDelete) {
      failNextDelete = false
      throw new Error(`${key} delete offline`)
    }
    await realDelete(key)
  }

  const restored = await store.apply(2, { kind: 'restoreBackup' }, CTX)
  assert.equal(restored.ok && restored.layout.rev, 3)
  await advance(SAVE_DEBOUNCE_MS)
  await tick()
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 3)
  assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), true, 'the auto save could not delete the backup')

  await assert.rejects(store.flush(), /layout\.backup\.v1 delete offline/)
  assert.equal(fake.data.has(LAYOUT_BACKUP_KEY), false, 'the flush retried the delete')
  await store.flush()
  await store.close()
})

test('AC-5: close reports both a lost backup and its own failed main key write', async () => {
  const fake = makeFakeStorage()
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage: fake.storage, clock })
  assert.equal((await store.apply(0, { kind: 'groupCreate', name: 'A' }, CTX)).ok, true)
  assert.equal((await store.apply(1, { kind: 'reset' }, CTX)).ok, true)
  const backupSets = holdBackupSets(fake.storage)
  const failMain = failSets(fake.storage, LAYOUT_STORAGE_KEY)

  // The auto save writes the reset (rev 2), then waits on the backup
  await advance(SAVE_DEBOUNCE_MS)
  await backupSets.started
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 2)

  const c = await store.apply(2, { kind: 'groupCreate', name: 'C' }, CTX)
  assert.equal(c.ok && c.layout.rev, 3)
  failMain.on = true
  const closing = store.close()
  await tick()
  backupSets.release()
  // The main key error of this call comes first, then the lost backup
  await assert.rejects(closing, aggregateOf(/^layout\.v1 offline$/, /^layout\.backup\.v1 offline$/))
  assert.equal((fake.data.get(LAYOUT_STORAGE_KEY) as Layout).rev, 2)
})

test('AC-6 (#15): each write of the layout tells its rev and whether it failed; a failed one is kept and tried at the next change', async () => {
  const { storage, data } = makeFakeStorage()
  const { clock, advance } = makeFakeClock()
  const store = createLayoutStore({ storage, clock })
  const set = storage.set.bind(storage)
  const disk = { full: true }
  storage.set = async (key, value) => {
    if (disk.full && key === LAYOUT_STORAGE_KEY) throw new Error('disk full')
    await set(key, value)
  }
  const states: { rev: number; failed: boolean }[] = []
  const stop = store.onSaveState(({ rev, failed }) => states.push({ rev, failed }))
  const edit = async (name: string) => {
    const res = await store.apply((await store.load()).rev, { kind: 'groupCreate', name }, CTX)
    assert.ok(res.ok)
  }

  await edit('one')
  assert.deepEqual([states, store.lastSave()?.failed === true], [[], false], 'not written yet')
  await advance(SAVE_DEBOUNCE_MS)
  await tick()
  assert.deepEqual([states, store.lastSave()?.failed === true], [[{ rev: 1, failed: true }], true])
  assert.deepEqual([groupNames(await store.load()), data.has(LAYOUT_STORAGE_KEY)], [['one'], false])

  await edit('two')
  assert.equal(store.lastSave()?.failed === true, true, 'accepting an edit writes nothing yet')
  await advance(SAVE_DEBOUNCE_MS)
  await tick()
  assert.deepEqual(states.at(-1), { rev: 2, failed: true })

  disk.full = false
  await edit('three')
  await advance(SAVE_DEBOUNCE_MS)
  await tick()
  assert.deepEqual([states.length, states.at(-1), store.lastSave()?.failed === true], [3, { rev: 3, failed: false }, false])
  assert.deepEqual(groupNames(data.get(LAYOUT_STORAGE_KEY) as Layout), ['one', 'two', 'three'])

  stop()
  await edit('four')
  await store.close()
  assert.equal(states.length, 3)
})

test('AC-6 (#15): a lost backup is not a failed layout', async () => {
  const { storage } = makeFakeStorage()
  const store = createLayoutStore({ storage, clock: makeFakeClock().clock })
  const set = storage.set.bind(storage)
  storage.set = async (key, value) => {
    if (key === LAYOUT_BACKUP_KEY) throw new Error('disk full')
    await set(key, value)
  }
  const states: { rev: number; failed: boolean }[] = []
  store.onSaveState(({ rev, failed }) => states.push({ rev, failed }))
  const res = await store.apply(0, { kind: 'reset' }, CTX)
  assert.ok(res.ok)
  await assert.rejects(store.flush(), /disk full/)
  assert.deepEqual([states, store.lastSave()?.failed === true], [[{ rev: 1, failed: false }], false])
})

test('AC-6 (#15): the last write is told with its own rev, not that of an edit not written yet, and each write after the ones before it', async () => {
  const { storage } = makeFakeStorage()
  const { clock, advance } = makeFakeClock()
  const set = storage.set.bind(storage)
  const disk = { full: true }
  storage.set = async (key, value) => {
    if (disk.full && key === LAYOUT_STORAGE_KEY) throw new Error('disk full')
    await set(key, value)
  }
  const states: SaveState[] = []
  const open = () => {
    const store = createLayoutStore({ storage, clock })
    store.onSaveState((state) => states.push(state))
    return store
  }
  const edit = async (store: LayoutStore, name: string) => {
    assert.ok((await store.apply((await store.load()).rev, { kind: 'groupCreate', name }, CTX)).ok)
  }
  const saveDue = async () => {
    await advance(SAVE_DEBOUNCE_MS)
    await tick()
  }

  const store = open()
  assert.equal(store.lastSave(), null)
  await edit(store, 'one')
  await saveDue()
  await edit(store, 'two')
  assert.equal((await store.load()).rev, 2)
  assert.deepEqual([store.lastSave(), states[0].rev, states[0].failed], [states[0], 1, true])
  await saveDue()
  await assert.rejects(store.flush(), /disk full/)
  disk.full = false
  await store.flush()
  assert.deepEqual(states.map(({ rev, failed }) => [rev, failed]), [[1, true], [2, true], [2, true], [2, false]])
  assert.deepEqual(store.lastSave(), states[3])

  const next = open()
  assert.equal(next.lastSave(), null, 'it wrote nothing yet')
  await edit(next, 'three')
  await next.close()
  const seqs = states.map(({ seq }) => seq)
  assert.deepEqual([seqs.length, seqs], [5, [...new Set(seqs)].sort((a, b) => a - b)], 'a store made later goes on after it')
  assert.ok(seqs[0] >= 1_790_000_000_000, 'from the clock: a store in another process goes on after it too')
})
