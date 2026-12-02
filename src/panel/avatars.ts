// The panel's avatar pictures (docs/design.md 12.3): fetched by key, kept, and shown only when safe.
import type { Bot } from '../protocol.ts'

export type AvatarDisplay = { kind: 'image'; src: string } | { kind: 'text'; text: string }

export type PanelAvatarCache = {
  /** Cached safe data URI, null (known absent/rejected), or undefined (not yet loaded). */
  get(key: string): string | null | undefined
  /** Fetch missing keys in batches of ≤8, deduplicating in-flight calls. Resolves true if any entry changed. */
  ensure(keys: readonly string[]): Promise<boolean>
  /** Drop entries outside activeKeys when cache size exceeds maxEntries. */
  prune(activeKeys: ReadonlySet<string>): void
}

const BATCH = 8
const MAX_ENTRIES = 256

const SAFE_PREFIX = /^data:image\/(?:png|svg\+xml);base64,/
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

/** Whether `value` is a PNG or SVG data URI with a whole, standard base64 body. */
export function isSafeAvatarDataUri(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const prefix = SAFE_PREFIX.exec(value)?.[0]
  if (prefix === undefined) return false
  const body = value.slice(prefix.length)
  return body.length % 4 === 0 && BASE64.test(body)
}

export function createPanelAvatarCache(deps: {
  fetchAvatars(keys: readonly string[]): Promise<{ avatars: Record<string, string | null> }>
  maxEntries?: number
}): PanelAvatarCache {
  const { fetchAvatars, maxEntries = MAX_ENTRIES } = deps
  const pictures = new Map<string, string | null>()
  const loading = new Map<string, Promise<boolean>>()

  /** Asks again for keys the worker left out of a full answer, until a call answers none. Never rejects. */
  async function load(batch: readonly string[]): Promise<boolean> {
    let changed = false
    let missing = batch
    try {
      while (missing.length > 0) {
        const { avatars } = await fetchAvatars(missing)
        const answered = missing.filter((key) => Object.hasOwn(avatars, key))
        if (answered.length === 0) break
        for (const key of answered) pictures.set(key, isSafeAvatarDataUri(avatars[key]) ? avatars[key] : null)
        changed = true
        missing = missing.filter((key) => !Object.hasOwn(avatars, key))
      }
    } catch {
      return changed
    }
    return changed
  }

  return {
    get: (key) => pictures.get(key),
    async ensure(keys) {
      const missing = [...new Set(keys)].filter((key) => !pictures.has(key))
      const toAsk = missing.filter((key) => !loading.has(key))
      for (let at = 0; at < toAsk.length; at += BATCH) {
        const batch = toAsk.slice(at, at + BATCH)
        const done = load(batch).finally(() => batch.forEach((key) => loading.delete(key)))
        for (const key of batch) loading.set(key, done)
      }
      const changes = await Promise.all(new Set(missing.map((key) => loading.get(key))))
      return changes.includes(true)
    },
    prune(activeKeys) {
      if (pictures.size <= maxEntries) return
      for (const key of pictures.keys()) if (!activeKeys.has(key)) pictures.delete(key)
    },
  }
}

/** The first code point of the name, upper-cased when it is an ASCII letter. */
function firstLetter(name: string): string {
  const first = [...name][0] ?? ''
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first
}

export function avatarDisplayOf(
  bot: Pick<Bot, 'avatarKey' | 'fallback' | 'name'>,
  cache: Pick<PanelAvatarCache, 'get'>,
): AvatarDisplay {
  const picture = bot.avatarKey === null ? null : cache.get(bot.avatarKey)
  if (isSafeAvatarDataUri(picture)) return { kind: 'image', src: picture }
  return { kind: 'text', text: bot.fallback.trim() === '' ? firstLetter(bot.name) : bot.fallback }
}
