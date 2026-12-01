import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createLayoutStore,
  LAYOUT_STORAGE_KEY,
  SAVE_DEBOUNCE_MS,
  type LayoutClock,
  type LayoutStorage,
} from '../src/board/layout-store.ts'
import type { InferredGraph, Layout } from '../src/board/layout.ts'

const BOT_1 = '00000000-0000-4000-8000-000000000001'
const BOT_2 = '00000000-0000-4000-8000-000000000002'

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
