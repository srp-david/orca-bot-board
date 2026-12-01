// Persistence, revision conflict checking, debounced saving, and backup store (docs/design.md 5.3, 5.4, 7.5).
import {
  applyEdit,
  cloneLayout,
  createEmptyLayout,
  type InferredGraph,
  type Layout,
  type LayoutErrorCode,
  type LayoutOp,
} from './layout.ts'

export const LAYOUT_STORAGE_KEY = 'layout.v1'
export const LAYOUT_BACKUP_KEY = 'layout.backup.v1'
export const SAVE_DEBOUNCE_MS = 1000

export type LayoutStorage = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
}

export type TimerHandle = unknown

export type LayoutClock = {
  now(): number
  setTimeout(fn: () => void, ms: number): TimerHandle
  clearTimeout(handle: TimerHandle): void
}

export type StoreContext = {
  knownBotIds: readonly string[]
  graph: InferredGraph
}

export type StoreApplyErrorCode = 'conflict' | LayoutErrorCode

export type StoreApplyResult =
  | { ok: true; layout: Layout }
  | { ok: false; reason: StoreApplyErrorCode }

export type LayoutStore = {
  load(): Promise<Layout>
  apply(baseRev: number, op: LayoutOp, ctx: StoreContext): Promise<StoreApplyResult>
  onChange(cb: (layout: Layout) => void): () => void
  flush(): Promise<void>
  dispose(): void
}

export type CreateLayoutStoreOptions = {
  storage: LayoutStorage
  clock?: LayoutClock
}

const defaultClock: LayoutClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export function createLayoutStore(options: CreateLayoutStoreOptions): LayoutStore {
  const { storage } = options
  const clock = options.clock ?? defaultClock

  let loaded = false
  let current: Layout = createEmptyLayout()
  let dirty = false
  let timer: TimerHandle | null = null
  const listeners = new Set<(layout: Layout) => void>()

  function notify(layout: Layout): void {
    for (const cb of listeners) {
      cb(cloneLayout(layout))
    }
  }

  function scheduleSave(): void {
    dirty = true
    if (timer !== null) return
    timer = clock.setTimeout(() => {
      timer = null
      void flush()
    }, SAVE_DEBOUNCE_MS)
  }

  async function flush(): Promise<void> {
    if (timer !== null) {
      clock.clearTimeout(timer)
      timer = null
    }
    if (!dirty) return
    const snapshot = cloneLayout(current)
    dirty = false
    try {
      await storage.set(LAYOUT_STORAGE_KEY, snapshot)
    } catch {
      // Keep working from memory; retry on the next change (docs/design.md 11).
      dirty = true
    }
  }

  async function load(): Promise<Layout> {
    if (!loaded) {
      const raw = await storage.get(LAYOUT_STORAGE_KEY)
      current = raw && typeof raw === 'object' ? cloneLayout(raw as Layout) : createEmptyLayout()
      loaded = true
    }
    return cloneLayout(current)
  }

  async function apply(
    baseRev: number,
    op: LayoutOp,
    ctx: StoreContext,
  ): Promise<StoreApplyResult> {
    if (!loaded) await load()
    if (baseRev !== current.rev) {
      return { ok: false, reason: 'conflict' }
    }
    const res = applyEdit(current, op, {
      knownBotIds: ctx.knownBotIds,
      graph: ctx.graph,
      now: clock.now(),
    })
    if (!res.ok) return res

    current = { ...res.layout, rev: current.rev + 1 }
    scheduleSave()
    notify(current)
    return { ok: true, layout: cloneLayout(current) }
  }

  function onChange(cb: (layout: Layout) => void): () => void {
    listeners.add(cb)
    return () => {
      listeners.delete(cb)
    }
  }

  function dispose(): void {
    if (timer !== null) {
      clock.clearTimeout(timer)
      timer = null
    }
    listeners.clear()
  }

  return { load, apply, onChange, flush, dispose }
}
