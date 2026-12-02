// Persistence, revision conflict checking, debounced saving, schema guard, and backup store
// (docs/design.md 5.3, 5.4, 7.5).
import {
  applyEdit,
  cloneLayout,
  createEmptyLayout,
  isValidBotId,
  isValidGroupId,
  LAYOUT_SCHEMA,
  touchLayout,
  type InferredGraph,
  type Layout,
  type LayoutBot,
  type LayoutErrorCode,
  type LayoutGroup,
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

/** How a write of the layout went, the rev it was of, and its place among all writes: a later one has a higher `seq`. */
export type SaveState = { rev: number; failed: boolean; seq: number }

/** What `layout.get` answers. Only within one `worker` does a higher `seq` say which write is later. */
export type LayoutAnswer = Layout & { saveState?: SaveState & { worker: string } }

export type LayoutStore = {
  load(): Promise<Layout>
  apply(baseRev: number, op: LayoutOp, ctx: StoreContext): Promise<StoreApplyResult>
  touch(botIds: readonly string[], now?: number): Promise<void>
  onChange(cb: (layout: Layout) => void): () => void
  /** After every write of the layout, also one no caller waits for. A lost backup is not told here. */
  onSaveState(cb: (state: SaveState) => void): () => void
  /** The last write of the layout; null before the first. */
  lastSave(): SaveState | null
  isReadOnly(): boolean
  /** Saves pending changes, then rejects once with every error no caller has seen yet: this
   *  call's main key error first, then backup write/delete errors in the order they happened.
   *  One error is thrown as is; two or more as an AggregateError. */
  flush(): Promise<void>
  /** Stops taking edits, waits for accepted ones, saves, and disposes; rejects as flush does. */
  close(): Promise<void>
  dispose(): void
}

export type CreateLayoutStoreOptions = {
  storage: LayoutStorage
  clock?: LayoutClock
}

type BackupAction =
  | { kind: 'none' }
  | { kind: 'set'; layout: Layout }
  | { kind: 'delete' }

type LoadedRecord = {
  layout: Layout
  readOnly: boolean
}

const defaultClock: LayoutClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Placeholder migration hook for schema versions older than LAYOUT_SCHEMA (currently 1). */
export function migrateLayout(raw: Record<string, unknown>): Layout | null {
  const schema = raw.schema
  if (typeof schema !== 'number' || !Number.isInteger(schema) || schema >= LAYOUT_SCHEMA) {
    return null
  }
  // No schema version older than 1 exists yet.
  return createEmptyLayout()
}

function parseV1Layout(raw: Record<string, unknown>): Layout | null {
  const rev = isNonNegInt(raw.rev) ? raw.rev : 0
  const updatedAt = isFiniteNumber(raw.updatedAt) ? raw.updatedAt : 0
  const mode = raw.mode === 'auto' || raw.mode === 'manual' ? raw.mode : null
  const locked = typeof raw.locked === 'boolean' ? raw.locked : true
  if (mode === null || !Array.isArray(raw.groups) || !isPlainObject(raw.bots)) return null

  const groups: LayoutGroup[] = []
  const seenGroupIds = new Set<string>()
  for (const item of raw.groups) {
    if (!isPlainObject(item)) return null
    if (
      typeof item.id !== 'string' ||
      !isValidGroupId(item.id) ||
      seenGroupIds.has(item.id) ||
      typeof item.name !== 'string' ||
      typeof item.collapsed !== 'boolean'
    ) {
      return null
    }
    seenGroupIds.add(item.id)
    groups.push({ id: item.id, name: item.name, collapsed: item.collapsed })
  }

  const bots: Record<string, LayoutBot> = {}
  for (const [id, entry] of Object.entries(raw.bots)) {
    if (!isValidBotId(id) || !isPlainObject(entry)) return null
    const parent = entry.parent === null ? null : typeof entry.parent === 'string' && isValidBotId(entry.parent) ? entry.parent : undefined
    const group = entry.group === null ? null : typeof entry.group === 'string' && isValidGroupId(entry.group) ? entry.group : undefined
    if (
      parent === undefined ||
      group === undefined ||
      !isNonNegInt(entry.order) ||
      !isFiniteNumber(entry.lastSeenAt)
    ) {
      return null
    }
    bots[id] = { parent, group, order: entry.order, lastSeenAt: entry.lastSeenAt }
  }

  return { schema: LAYOUT_SCHEMA, rev, updatedAt, mode, locked, groups, bots }
}

function loadStoredRecord(raw: unknown): LoadedRecord {
  if (!isPlainObject(raw) || typeof raw.schema !== 'number' || !Number.isInteger(raw.schema)) {
    return { layout: createEmptyLayout(), readOnly: false }
  }

  if (raw.schema > LAYOUT_SCHEMA) {
    return {
      layout: {
        schema: raw.schema,
        rev: isNonNegInt(raw.rev) ? raw.rev : 0,
        updatedAt: isFiniteNumber(raw.updatedAt) ? raw.updatedAt : 0,
        mode: 'auto',
        locked: true,
        groups: [],
        bots: {},
      },
      readOnly: true,
    }
  }

  if (raw.schema < LAYOUT_SCHEMA) {
    return { layout: migrateLayout(raw) ?? createEmptyLayout(), readOnly: false }
  }

  return { layout: parseV1Layout(raw) ?? createEmptyLayout(), readOnly: false }
}

let lastSeq = 0

/** From the clock, as a worker that starts again goes on after the writes of the one before it. */
function nextSeq(now: number): number {
  lastSeq = Math.max(lastSeq + 1, now)
  return lastSeq
}

export function createLayoutStore(options: CreateLayoutStoreOptions): LayoutStore {
  const { storage } = options
  const clock = options.clock ?? defaultClock

  let loading: Promise<void> | null = null
  let readOnly = false
  let current: Layout = createEmptyLayout()
  let backup: Layout | null = null
  let backupLoaded = false
  let dirty = false
  let backupAction: BackupAction = { kind: 'none' }
  let timer: TimerHandle | null = null
  let writing: Promise<void> | null = null
  // Backup write/delete errors no flush or close has reported yet, in the order they happened.
  let unreported: unknown[] = []
  // A delete that failed since the last writeAll call began; not retried until the next one.
  let stalledDelete: BackupAction | null = null
  const listeners = new Set<(layout: Layout) => void>()
  const saveListeners = new Set<(state: SaveState) => void>()
  let lastSave: SaveState | null = null
  // Edits run one at a time: check rev, applyEdit, and commit happen with nothing in between.
  let queue: Promise<unknown> = Promise.resolve()
  let closed = false

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    if (closed) return Promise.reject(new Error('layout store is closed'))
    const run = queue.then(task)
    queue = run.catch(() => undefined)
    return run
  }

  function notify(layout: Layout): void {
    for (const cb of listeners) {
      cb(cloneLayout(layout))
    }
  }

  function tellSave(rev: number, failed: boolean): void {
    const state = { rev, failed, seq: nextSeq(clock.now()) }
    lastSave = state
    for (const cb of saveListeners) cb(state)
  }

  function scheduleSave(): void {
    if (readOnly || timer !== null) return
    timer = clock.setTimeout(() => {
      timer = null
      // A failed save keeps working from memory and retries on the next change (docs/design.md 11).
      // Backup errors stay in `unreported` for the next flush or close.
      writeAll().catch(() => undefined)
    }, SAVE_DEBOUNCE_MS)
  }

  function backupDue(): boolean {
    return backupAction.kind !== 'none' && backupAction !== stalledDelete
  }

  function hasPendingWrites(): boolean {
    return !readOnly && (dirty || backupDue())
  }

  /**
   * The only writer: writes the latest state, then again while changes arrived during the write.
   * Throws only a main key error (the change stays pending and is retried). A failed backup write
   * or delete never holds up the main key writes after it: its error goes to `unreported`; a lost
   * backup is dropped and a failed delete stays pending for the next writeAll call.
   */
  async function writePending(): Promise<void> {
    while (!readOnly && (dirty || backupDue())) {
      const snapshot = dirty ? cloneLayout(current) : null
      const pendingBackup: BackupAction = backupDue() ? backupAction : { kind: 'none' }
      dirty = false
      if (pendingBackup.kind !== 'none') backupAction = { kind: 'none' }

      // The main key goes first, so the disk never holds a backup whose reset is not in the main key.
      if (snapshot !== null) {
        try {
          await storage.set(LAYOUT_STORAGE_KEY, snapshot)
        } catch (err) {
          dirty = true
          if (backupAction.kind === 'none') backupAction = pendingBackup
          tellSave(snapshot.rev, true)
          throw err
        }
        tellSave(snapshot.rev, false)
      }

      if (pendingBackup.kind === 'set') {
        try {
          await storage.set(LAYOUT_BACKUP_KEY, cloneLayout(pendingBackup.layout))
        } catch (err) {
          // The reset is saved; its backup is lost, so restore answers no_backup. Not retried.
          if (backupAction.kind === 'none') backup = null
          unreported.push(err)
        }
      } else if (pendingBackup.kind === 'delete') {
        try {
          await storage.delete(LAYOUT_BACKUP_KEY)
        } catch (err) {
          if (backupAction.kind === 'none') {
            backupAction = pendingBackup
            stalledDelete = pendingBackup
          }
          unreported.push(err)
        }
      }
    }
  }

  /** Resolves once the write in progress and every write after it are done; rejects on a main key error. */
  async function writeAll(): Promise<void> {
    // Each call retries a delete that failed before it, once.
    stalledDelete = null
    for (;;) {
      if (writing === null) {
        if (!hasPendingWrites()) return
        writing = writePending().finally(() => {
          writing = null
        })
      }
      await writing
    }
  }

  /** Writes everything pending, then reports this call's main key error and every backup error
   *  no caller has seen yet, together and once. */
  async function flush(): Promise<void> {
    if (timer !== null) {
      clock.clearTimeout(timer)
      timer = null
    }
    const errors: unknown[] = []
    try {
      await writeAll()
    } catch (err) {
      errors.push(err)
    }
    errors.push(...unreported)
    unreported = []
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'layout save failed')
  }

  /** One shared first read; a failed read is retried by the next caller. */
  function ensureLoaded(): Promise<void> {
    loading ??= (async () => {
      const record = loadStoredRecord(await storage.get(LAYOUT_STORAGE_KEY))
      current = record.layout
      readOnly = record.readOnly
    })().catch((err: unknown) => {
      loading = null
      throw err
    })
    return loading
  }

  async function load(): Promise<Layout> {
    await ensureLoaded()
    return cloneLayout(current)
  }

  /**
   * The backup is live only right after a reset (docs/design.md 7.4): reset stores it with
   * rev = (main rev after reset) + 1. Once the main rev reaches it (a restore, or any later change
   * that raises rev), it is consumed and removed, even when an earlier delete failed.
   */
  async function liveBackup(): Promise<Layout | null> {
    if (!backupLoaded) {
      const raw = await storage.get(LAYOUT_BACKUP_KEY)
      const record = raw === null || raw === undefined ? null : loadStoredRecord(raw)
      backup = record === null || record.readOnly ? null : record.layout
      backupLoaded = true
    }
    if (backup !== null && backup.rev <= current.rev) {
      backup = null
      backupAction = { kind: 'delete' }
      scheduleSave()
    }
    return backup
  }

  function apply(baseRev: number, op: LayoutOp, ctx: StoreContext): Promise<StoreApplyResult> {
    return serialize(() => applyNow(baseRev, op, ctx))
  }

  async function applyNow(
    baseRev: number,
    op: LayoutOp,
    ctx: StoreContext,
  ): Promise<StoreApplyResult> {
    await ensureLoaded()
    if (baseRev !== current.rev) {
      return { ok: false, reason: 'conflict' }
    }
    const res = applyEdit(current, op, {
      knownBotIds: ctx.knownBotIds,
      graph: ctx.graph,
      now: clock.now(),
      backup: op.kind === 'restoreBackup' && !readOnly ? await liveBackup() : null,
    })
    if (!res.ok) return res

    const nextRev = current.rev + 1
    if (op.kind === 'reset') {
      backup = { ...cloneLayout(current), rev: nextRev + 1 }
      backupLoaded = true
      backupAction = { kind: 'set', layout: cloneLayout(backup) }
    } else if (op.kind === 'restoreBackup') {
      // Main key is written before the backup is deleted; the restored rev marks it consumed.
      backup = null
      backupAction = { kind: 'delete' }
    }

    current = { ...res.layout, rev: nextRev }
    dirty = true
    scheduleSave()
    notify(current)
    return { ok: true, layout: cloneLayout(current) }
  }

  function touch(botIds: readonly string[], now?: number): Promise<void> {
    return serialize(() => touchNow(botIds, now))
  }

  async function touchNow(botIds: readonly string[], now?: number): Promise<void> {
    await ensureLoaded()
    if (readOnly) return

    const res = touchLayout(current, botIds, now ?? clock.now())
    if (!res.changed) return

    // rev rises only when the layout itself changes (docs/design.md 5.3), not for lastSeenAt.
    current = res.structuralChange ? { ...res.layout, rev: current.rev + 1 } : res.layout
    dirty = true
    scheduleSave()
    if (res.structuralChange) notify(current)
  }

  function onChange(cb: (layout: Layout) => void): () => void {
    listeners.add(cb)
    return () => {
      listeners.delete(cb)
    }
  }

  function onSaveState(cb: (state: SaveState) => void): () => void {
    saveListeners.add(cb)
    return () => {
      saveListeners.delete(cb)
    }
  }

  function isReadOnly(): boolean {
    return readOnly
  }

  function dispose(): void {
    if (timer !== null) {
      clock.clearTimeout(timer)
      timer = null
    }
    listeners.clear()
    saveListeners.clear()
  }

  async function close(): Promise<void> {
    closed = true
    try {
      await queue
      await flush()
    } finally {
      dispose()
    }
  }

  return { load, apply, touch, onChange, onSaveState, lastSave: () => lastSave, isReadOnly, flush, close, dispose }
}
