// The `relations.v1` store (docs/design.md 5.2, 5.4): keeps the relation evidence across restarts.
// Storage and clock come in; no host calls of its own.
import type { LayoutStorage } from '../board/layout-store.ts'
import {
  emptyRelationsState,
  evidenceFrom,
  infer,
  ingest,
  MAX_PAIRS,
  SEEN_ITEMS_MAX,
  type PairScores,
  type RelationsState,
} from './relations.ts'
import { resolveHandles, type RawInput, type Relations } from './snapshot.ts'

export const RELATIONS_STORAGE_KEY = 'relations.v1'
/** At most one write in this long (design 5.2). */
export const SAVE_INTERVAL_MS = 60_000

export type RelationsStorage = Pick<LayoutStorage, 'get' | 'set'>
export type RelationsClock = { now(): number }

/**
 * Where the state came from: nothing stored (`empty`), the stored value (`loaded`), or a stored
 * value of a newer schema or the wrong shape, set aside for an empty start (`reset`). A reset value
 * stays in storage until the first change is saved over it.
 */
export type Restored = 'empty' | 'loaded' | 'reset'

export type RelationsStore = {
  load(): Promise<void>
  /** Counts the evidence in `raw` at `now`, infers again, and saves when it is time to. */
  update(raw: RawInput, now: number): Promise<void>
  /** `relations` is the last update's result, null before the first. */
  current(): { state: RelationsState; relations: Relations | null; restored: Restored }
  /** Saves a change held back by the 60-second limit at once (for shutdown). */
  flush(): Promise<void>
  /** Stops updating and saving; a change not flushed is dropped. */
  dispose(): void
}

const BOT_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PAIR_KEY = new RegExp(`^(${BOT_ID})\\|(${BOT_ID})$`, 'i')
const ITEM_KEY = /^[0-9a-f]{16}$/

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isScore = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
/** Exactly these keys, no more: a key the store never writes means the value is not one it wrote. */
const hasKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k))

/**
 * A stored value as a state, or null when it is not schema 1 in exactly the shape `relations.ts`
 * writes: one key it does not write, at the top or in a pair, and none of the value is used.
 */
function parseState(value: unknown): RelationsState | null {
  if (!isRecord(value) || value.schema !== 1) return null
  if (!hasKeys(value, ['schema', 'lastSequence', 'pairs', 'seenItems'])) return null
  const { lastSequence, pairs, seenItems } = value
  if (typeof lastSequence !== 'number' || !Number.isSafeInteger(lastSequence) || lastSequence < -1) return null
  if (!isRecord(pairs) || Object.keys(pairs).length > MAX_PAIRS) return null
  if (!Array.isArray(seenItems) || seenItems.length > SEEN_ITEMS_MAX) return null
  if (!seenItems.every((k) => typeof k === 'string' && ITEM_KEY.test(k))) return null

  const parsed: Record<string, PairScores> = {}
  for (const key of Object.keys(pairs).sort()) {
    const ids = key.match(PAIR_KEY)
    const p = pairs[key]
    if (ids === null || ids[1] === ids[2] || !isRecord(p) || !hasKeys(p, ['delegates', 'asks', 'lastAt'])) return null
    if (!isScore(p.delegates) || !isScore(p.asks) || typeof p.lastAt !== 'number' || !Number.isFinite(p.lastAt)) return null
    parsed[key] = { delegates: p.delegates, asks: p.asks, lastAt: p.lastAt }
  }
  return { schema: 1, lastSequence, pairs: parsed, seenItems: [...seenItems] }
}

export function createRelationsStore({ storage, clock }: { storage: RelationsStorage; clock: RelationsClock }): RelationsStore {
  let state = emptyRelationsState()
  let relations: Relations | null = null
  let restored: Restored = 'empty'
  /** The state as last saved, or as found when there is nothing of ours to save over yet. */
  let saved = JSON.stringify(state)
  let lastWriteAt: number | null = null
  let loading: Promise<void> | null = null
  let writing: Promise<void> = Promise.resolve()
  let disposed = false

  function load(): Promise<void> {
    loading ??= (async () => {
      const value = await storage.get(RELATIONS_STORAGE_KEY)
      const parsed = value === null || value === undefined ? null : parseState(value)
      restored = parsed !== null ? 'loaded' : value === null || value === undefined ? 'empty' : 'reset'
      state = parsed ?? emptyRelationsState()
      saved = JSON.stringify(state)
    })().catch((error: unknown) => {
      loading = null
      throw error
    })
    return loading
  }

  /**
   * Writes the state when it differs from the saved one and, unless `force`, 60 s or more after
   * the last write. Writes go one at a time; a failed one is tried again on a later save.
   */
  function save(force: boolean): Promise<void> {
    const next = writing.catch(() => {}).then(async () => {
      const json = JSON.stringify(state)
      if (disposed || json === saved) return
      const at = clock.now()
      if (!force && lastWriteAt !== null && at - lastWriteAt < SAVE_INTERVAL_MS) return
      lastWriteAt = at
      await storage.set(RELATIONS_STORAGE_KEY, JSON.parse(json))
      saved = json
    })
    writing = next
    return next
  }

  return {
    load,
    async update(raw, now) {
      if (disposed) return
      await load()
      if (disposed) return
      state = ingest(state, evidenceFrom(raw), now)
      relations = infer(state, resolveHandles(raw).botIds, now)
      await save(false)
    },
    current: () => ({ state, relations, restored }),
    async flush() {
      if (disposed || loading === null) return
      await loading
      await save(true)
    },
    dispose() {
      disposed = true
    },
  }
}
