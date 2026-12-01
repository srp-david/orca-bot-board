// Relation evidence and inference (docs/design.md 5.2, 6.2, 6.3).
// Pure: no Node modules, no host calls, no clock, so the panel can load it too. `now` comes in.
import type { Edge, Structure } from '../protocol.ts'
import { resolveHandles, type RawInput } from './snapshot.ts'

// --- Stored state (design 5.2) ----------------------------------------------------------------

/** Evidence one way, `from|to`: decayed as of `lastAt`. */
export type PairScores = { delegates: number; asks: number; lastAt: number }

/** What `relations.v1` holds: bot ids, numbers and hashes only, never a mail's or an item's text. */
export type RelationsState = {
  schema: 1
  /** The highest mail `sequence` already counted; mail at or below it is never counted again. */
  lastSequence: number
  /** Keyed `<from bot id>|<to bot id>`, in key order. */
  pairs: Record<string, PairScores>
  /** Hashes of item uids already counted (`itemKey`), oldest first. */
  seenItems: string[]
}

export const emptyRelationsState = (): RelationsState => ({ schema: 1, lastSequence: -1, pairs: {}, seenItems: [] })

// --- Evidence (design 6.2) --------------------------------------------------------------------

type Kind = Edge['kind']

/** Points for one relation, from the bot that hands work over to the one that takes it. */
type Points = { from: string; to: string; kind: Kind; points: number }

export type Evidence = {
  /** The highest `sequence` in the inbox read, counted or not; null without an inbox. */
  lastSequence: number | null
  mails: (Points & { sequence: number })[]
  /** `key` is `itemKey(uid)`: the uid itself is not kept. */
  items: (Points & { key: string })[]
}

/**
 * Design 6.2's table for mail between two bots' chats: a handoff and a question go the mail's
 * way, a status report goes back up, from the bot that is reported to.
 */
const MAIL_POINTS: Record<string, { kind: Kind; points: number; reverse: boolean }> = {
  handoff: { kind: 'delegates', points: 3, reverse: false },
  status: { kind: 'delegates', points: 1, reverse: true },
  question: { kind: 'asks', points: 1, reverse: false },
}

/** B's item made by A: A delegates to B. */
const MADE_BY_POINTS = 3

const BOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 64-bit FNV-1a over UTF-16 code units, as 16 hex digits: a short, one-way item key. */
export function itemKey(uid: string): string {
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < uid.length; i++) {
    hash ^= BigInt(uid.charCodeAt(i))
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return hash.toString(16).padStart(16, '0')
}

/**
 * The relation evidence in one set of reads. Mail counts only when both addresses resolve to two
 * different bots the way the Snapshot resolves them (design 6.2): run mailboxes, worker addresses,
 * unknown chats and chat ids two bots share never count.
 */
export function evidenceFrom(raw: RawInput): Evidence {
  const { botIds, partyOf } = resolveHandles(raw)
  const known = new Set(botIds.filter((id) => BOT_ID.test(id)))
  const isPair = (from: string, to: string) => from !== to && known.has(from) && known.has(to)

  const messages = raw.inbox?.data?.messages ?? []
  const mails: Evidence['mails'] = []
  for (const m of messages) {
    const rule = Object.hasOwn(MAIL_POINTS, m.type) ? MAIL_POINTS[m.type] : undefined
    if (rule === undefined) continue
    const sender = partyOf(m.from_handle)
    const receiver = partyOf(m.to_handle)
    if (sender.kind !== 'bot' || receiver.kind !== 'bot') continue
    const [from, to] = rule.reverse ? [receiver.botId, sender.botId] : [sender.botId, receiver.botId]
    if (isPair(from, to)) mails.push({ sequence: m.sequence, from, to, kind: rule.kind, points: rule.points })
  }

  const items: Evidence['items'] = []
  for (const owner of botIds) {
    for (const item of raw.items?.[owner]?.data?.items ?? []) {
      const maker = item.madeBy?.botId
      if (maker !== undefined && isPair(maker, owner)) {
        items.push({ key: itemKey(item.uid), from: maker, to: owner, kind: 'delegates', points: MADE_BY_POINTS })
      }
    }
  }

  return {
    lastSequence: messages.length > 0 ? Math.max(...messages.map((m) => m.sequence)) : null,
    mails,
    items,
  }
}

// --- Aggregation (design 5.2) -----------------------------------------------------------------

const pairKey = (from: string, to: string) => `${from}|${to}`

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** How many counted item keys `seenItems` keeps; the oldest go first. */
export const SEEN_ITEMS_MAX = 2000
/** Scores halve every 7 days (design 5.2). */
export const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000
/** A pair worth less than this, both kinds together, is dropped. */
export const DROP_BELOW = 0.25
/** At most this many pairs are kept: over it, the weakest go, the lower pair key first on a tie. */
export const MAX_PAIRS = 500

/**
 * A pair's scores as of `now`, halved for every `HALF_LIFE_MS` since its `lastAt` (and never grown
 * when `now` is earlier). `ingest` and `infer` both decay through here.
 */
function decayed(p: PairScores, now: number): PairScores {
  const factor = 2 ** (-Math.max(0, now - p.lastAt) / HALF_LIFE_MS)
  return { delegates: p.delegates * factor, asks: p.asks * factor, lastAt: p.lastAt }
}

const weight = (p: PairScores) => p.delegates + p.asks

/**
 * Scores are decayed and summed in floating point, so a value exactly on a rule's boundary can come
 * out a rounding error either side, and two scores that are equal, or decayed along different paths
 * (one way decayed again when it took other evidence), can stop comparing equal. Every rule
 * compares scores through `compareScore`, with this relative slack: far above rounding, far below
 * any difference evidence makes, and below one millisecond of decay (about 1.15e-9).
 */
const SLACK = 1e-9

/** -1, 0 or 1 as score `x` is below, equal to or above `y` (a score or a threshold), rounding aside. */
function compareScore(x: number, y: number): -1 | 0 | 1 {
  if (Math.abs(x - y) <= SLACK * Math.max(Math.abs(x), Math.abs(y))) return 0
  return x < y ? -1 : 1
}

/**
 * Each of `list`'s places by `value`, smallest first. A value equal to the smallest of a run, by
 * `compareScore`, shares its place, so a sort by place and then by key breaks ties by key.
 */
function places<T>(list: readonly T[], value: (t: T) => number): Map<T, number> {
  const place = new Map<T, number>()
  let at = 0
  let first = Number.NaN
  // Ordered exactly, then grouped by compareScore: it is not transitive, so it cannot sort.
  for (const t of [...list].sort((x, y) => value(x) - value(y))) {
    if (Number.isNaN(first) || compareScore(value(t), first) !== 0) {
      at++
      first = value(t)
    }
    place.set(t, at)
  }
  return place
}

/**
 * New evidence added to the stored scores at `now`. Mail counts once by `sequence` (only above
 * `lastSequence`), an item once by its key (`seenItems`), so the same read twice changes nothing.
 * A pair that gets evidence is decayed to `now` first; the others keep their scores as of their
 * `lastAt`. Then pairs worth less than `DROP_BELOW` at `now` go, and the weakest over `MAX_PAIRS`.
 */
export function ingest(state: RelationsState, evidence: Evidence, now: number): RelationsState {
  const mails = new Map(evidence.mails.filter((m) => m.sequence > state.lastSequence).map((m) => [m.sequence, m]))
  const seen = new Set(state.seenItems)
  const items = new Map(evidence.items.filter((i) => !seen.has(i.key)).map((i) => [i.key, i]))
  const newKeys = [...items.keys()].sort(byKey)

  const added = new Map<string, { delegates: number; asks: number }>()
  for (const p of [...mails.values(), ...items.values()]) {
    const key = pairKey(p.from, p.to)
    const sum = added.get(key) ?? { delegates: 0, asks: 0 }
    sum[p.kind] += p.points
    added.set(key, sum)
  }

  const pairs: Record<string, PairScores> = { ...state.pairs }
  for (const [key, sum] of added) {
    const old = key in pairs ? decayed(pairs[key], now) : { delegates: 0, asks: 0 }
    pairs[key] = { delegates: old.delegates + sum.delegates, asks: old.asks + sum.asks, lastAt: now }
  }

  const worth = new Map(Object.keys(pairs).map((key) => [key, weight(decayed(pairs[key], now))]))
  const kept = [...worth.keys()].filter((key) => compareScore(worth.get(key)!, DROP_BELOW) >= 0)
  const place = places(kept, (key) => worth.get(key)!)
  const dropped = new Set(
    kept
      .sort((a, b) => place.get(a)! - place.get(b)! || byKey(a, b))
      .slice(0, Math.max(0, kept.length - MAX_PAIRS)),
  )

  return {
    schema: 1,
    lastSequence: Math.max(state.lastSequence, evidence.lastSequence ?? -1),
    pairs: Object.fromEntries(kept.filter((k) => !dropped.has(k)).sort(byKey).map((k) => [k, pairs[k]])),
    seenItems: [...state.seenItems, ...newKeys].slice(-SEEN_ITEMS_MAX),
  }
}

// --- Inference (design 6.2, 6.3) --------------------------------------------------------------

/** Both ways at least this, and within `MUTUAL_RATIO` of the larger: they hand work to each other. */
const MUTUAL_MIN = 2
const MUTUAL_RATIO = 0.3
/** A parent needs at least this much more delegation one way than the other. */
const PARENT_MIN = 2
/** Design 6.3: a hub's direct children are at least 3/5 (60%) of the connected bots, the hub included. */
const HUB_SHARE = { part: 3, whole: 5 }

const round2 = (n: number) => Math.round(n * 100) / 100

type Way = { score: number; lastAt: number }

/** One kind of evidence between two bots `a < b`, each way. */
type Between = { a: string; b: string; ab: Way; ba: Way }

const isMutual = (x: number, y: number) =>
  compareScore(Math.min(x, y), MUTUAL_MIN) >= 0 && compareScore(Math.abs(x - y), MUTUAL_RATIO * Math.max(x, y)) <= 0

/** The relations among `botIds` as of `now`: the main hierarchy, the secondary lines, a structure name. */
export function infer(state: RelationsState, botIds: readonly string[], now: number): { edges: Edge[]; structure: Structure } {
  const known = new Set(botIds)
  const between: Record<Kind, Map<string, Between>> = { delegates: new Map(), asks: new Map() }
  for (const [key, stored] of Object.entries(state.pairs)) {
    const [from, to] = key.split('|')
    const scores = decayed(stored, now)
    if (!known.has(from) || !known.has(to) || compareScore(weight(scores), DROP_BELOW) < 0) continue
    const [a, b] = from < to ? [from, to] : [to, from]
    for (const kind of ['delegates', 'asks'] as const) {
      if (compareScore(scores[kind], 0) <= 0) continue
      const pair = between[kind].get(pairKey(a, b)) ?? { a, b, ab: { score: 0, lastAt: 0 }, ba: { score: 0, lastAt: 0 } }
      pair[from === a ? 'ab' : 'ba'] = { score: scores[kind], lastAt: scores.lastAt }
      between[kind].set(pairKey(a, b), pair)
    }
  }

  // Each kind's edge points the stronger way, from the lower id `a` on a tie, and carries the larger
  // score and the difference as they are; mutual says both ways are alike.
  type Line = Edge & { net: number }
  const lines: Line[] = []
  for (const kind of ['delegates', 'asks'] as const) {
    for (const { a, b, ab, ba } of between[kind].values()) {
      const [from, to] = compareScore(ab.score, ba.score) >= 0 ? [a, b] : [b, a]
      lines.push({
        from,
        to,
        kind,
        score: round2(Math.max(ab.score, ba.score)),
        mutual: isMutual(ab.score, ba.score),
        primary: false,
        lastAt: Math.max(...[ab, ba].filter((way) => compareScore(way.score, 0) > 0).map((way) => way.lastAt)),
        net: Math.abs(ab.score - ba.score),
      })
    }
  }

  // Design 6.2: each bot's parent is its one strongest delegator, net at least 2; a tie at the top
  // leaves it without one. The strongest go in first; one that would close a cycle stays secondary.
  const candidates = new Map<string, Line[]>()
  for (const line of lines) {
    if (line.kind !== 'delegates' || line.mutual || compareScore(line.net, PARENT_MIN) < 0) continue
    candidates.set(line.to, [...(candidates.get(line.to) ?? []), line])
  }
  const chosen: Line[] = []
  for (const those of candidates.values()) {
    const top = Math.max(...those.map((line) => line.net))
    const best = those.filter((line) => compareScore(line.net, top) === 0)
    if (best.length === 1) chosen.push(best[0])
  }
  const place = places(chosen, (line) => -line.net)
  chosen.sort((x, y) => place.get(x)! - place.get(y)! || byKey(x.to, y.to) || byKey(x.from, y.from))
  const parent = new Map<string, string>()
  const closesCycle = (from: string, to: string) => {
    for (let at: string | undefined = from; at !== undefined; at = parent.get(at)) if (at === to) return true
    return false
  }
  for (const line of chosen) {
    if (closesCycle(line.from, line.to)) continue
    parent.set(line.to, line.from)
    line.primary = true
  }

  const edges: Edge[] = lines
    .sort((x, y) => byKey(x.from, y.from) || byKey(x.to, y.to) || byKey(x.kind, y.kind))
    .map(({ net: _net, ...edge }) => edge)
  return { edges, structure: structureOf(edges, parent) }
}

/** Design 6.3, first match wins. */
function structureOf(edges: Edge[], parent: Map<string, string>): Structure {
  if (edges.length === 0) return 'flat'
  const primary = edges.filter((e) => e.primary)
  const parents = new Set(primary.map((e) => e.from))
  if (parents.size === 1) {
    // Every primary edge leaves the one parent, so they count its direct children. Whole numbers,
    // so exactly 60% is a hub.
    const connected = new Set(edges.flatMap((e) => [e.from, e.to]))
    if (primary.length * HUB_SHARE.whole >= connected.size * HUB_SHARE.part) return 'hub'
  }
  const depth = (bot: string): number => (parent.has(bot) ? 1 + depth(parent.get(bot)!) : 0)
  if ([...parent.keys()].some((bot) => depth(bot) >= 2)) return 'layered'
  const mutual = edges.filter((e) => e.kind === 'delegates' && e.mutual).length
  if (mutual > primary.length) return 'mesh'
  return 'mixed'
}
