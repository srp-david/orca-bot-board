// Scheduler (docs/design.md 4.1, 8): decides what to read and when. Every read goes through one
// token bucket, one 60-second window and one lane, so the per-minute limits hold whatever the
// number of bots and no two reads ever run at once. It does not look inside what it reads: that is
// SnapshotBuilder's.
import type { Query } from '../reader/allowlist.ts'
import type { Result } from '../reader/orca-reader.ts'
import { createBucket, type BucketRate, type TokenBucket } from './bucket.ts'
import type { PresenceState } from './presence.ts'

export type Clock = {
  now(): number
  setTimeout(cb: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export type Reader = { read(query: Query): Promise<Result> }

/** What the latest Snapshot says about the bots (worked out by the worker, #7). */
export type PlanInput = { botIds: string[]; urgentBotIds: string[]; chatCountChanged: string[] }

export type SchedulerDeps = { clock: Clock; reader: Reader; planInput(): PlanInput }

export type PresenceSource = { state(): PresenceState }

export type RawRead = { query: Query; result: Result; at: number }

/** The plugin settings the Scheduler uses (docs/design.md 5.4). */
export type SchedulerSettings = { visibleSeconds: number; backgroundSeconds: number; demoData: boolean }

/** Orca events that bring `worktree ps` forward (docs/design.md 8.3). */
export type SchedulerEvent = 'agent.status.changed' | 'workspace.created' | 'workspace.removed'

export type RefreshOutcome = { started: true } | { started: false; retryAfterMs?: number }

export type Scheduler = {
  /** Read at every turn's start and on every call, so passing the same source again re-reads it. */
  setPresence(source: PresenceSource): void
  /** Out-of-range seconds fall back to the defaults; 1 to 59 background seconds count as 60. */
  setSettings(settings: SchedulerSettings): void
  refreshNow(): RefreshOutcome
  notifyEvent(kind: SchedulerEvent): void
  /**
   * One read the person asked for (design 8.4), outside the turns: it takes a token and its place in
   * the window and the lane as every read does. Null, with nothing read, when there is no token or
   * room now, or nothing is read at all.
   */
  readNow(query: Query): Promise<Result | null>
  stop(): Promise<void>
  onRaw(cb: (read: RawRead) => void): void
}

/** Off reads nothing: hidden with `backgroundSeconds = 0`, or demo data. */
type Tier = 'visible' | 'hidden' | 'off'
type ReadingTier = Exclude<Tier, 'off'>

const BUCKETS: Record<ReadingTier, BucketRate> = {
  visible: { perMinute: 20, capacity: 12 },
  hidden: { perMinute: 6, capacity: 6 },
}

/**
 * The most reads in any 60 s (design 8.2), by the tier of the token each read takes: a read starts
 * only while fewer than this many started in the 60 s before it, whatever their tiers.
 */
const WINDOW_MS = 60_000
const WINDOW_LIMIT: Record<ReadingTier, number> = { visible: 32, hidden: 12 }

const DEFAULT_SETTINGS: SchedulerSettings = { visibleSeconds: 20, backgroundSeconds: 60, demoData: false }

const within = (value: number, min: number, max: number) => Number.isFinite(value) && value >= min && value <= max

function normalize(settings: SchedulerSettings): SchedulerSettings {
  const visibleSeconds = within(settings.visibleSeconds, 15, 120)
    ? settings.visibleSeconds
    : DEFAULT_SETTINGS.visibleSeconds
  let backgroundSeconds = within(settings.backgroundSeconds, 0, 600)
    ? settings.backgroundSeconds
    : DEFAULT_SETTINGS.backgroundSeconds
  if (backgroundSeconds > 0 && backgroundSeconds < 60) backgroundSeconds = 60
  return { visibleSeconds, backgroundSeconds, demoData: settings.demoData === true }
}

const READS_PER_TURN = 6
const ITEM_SLOTS = 3
const URGENT_SLOTS = 2
const PERIODIC_MS = 60_000
const REFRESH_MAX_READS = 12
const REFRESH_COOLDOWN_MS = 30_000
/** Visible turns in a row with nothing new before the interval is stretched by STRETCH. */
const IDLE_TURNS = 6
const STRETCH = 1.5
const STRETCH_LIMIT_MS = 60_000

/** After a failure a piece of data waits 20 s, doubling with each failure in a row, up to 5 min. */
const backoffMs = (failuresInARow: number) => Math.min(300_000, 20_000 * 2 ** (failuresInARow - 1))

// Limits for the reads that need one (docs/design.md 8.3 leaves the numbers open).
const INBOX: Query = { kind: 'orchestration.inbox', limit: 50 }
const BOT_LIST: Query = { kind: 'bot.list' }
const WORKTREE_PS: Query = { kind: 'worktree.ps', limit: 200 }
const WORKER_LIST: Query = { kind: 'orchestration.workerList' }
const AUTOMATIONS: Query = { kind: 'automations.list' }

/**
 * A short fingerprint of a read's result, the same for equal results whatever the key order.
 * Only fingerprints are kept, never the results themselves.
 */
function fingerprint(result: Result): string {
  return hash53(canonical(result))
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** cyrb53: a 53-bit string hash, as hex. */
function hash53(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)
}

const itemQuery = (bot: string): Query => ({ kind: 'bot.item.list', bot })

/** One piece of data: a query kind, or a per-bot query for one bot. */
const keyOf = (query: Query): string => ('bot' in query ? `${query.kind}:${query.bot}` : query.kind)

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const { clock, reader } = deps
  const listeners: ((read: RawRead) => void)[] = []
  /** Per piece of data: the number of its last read (ties in time are common). */
  const lastRead = new Map<string, number>()
  /**
   * Per piece of data: when its last read was planned for, the start of its turn or the moment of a
   * refresh. The 60-second reads are timed from this, so a slow Reader does not push them back.
   */
  const plannedFor = new Map<string, number>()
  let reads = 0
  /** Per piece of data that is failing: failures in a row, and when it may be read again. */
  const failing = new Map<string, { count: number; until: number }>()
  /** Per piece of data: the fingerprint of its last result. */
  const fingerprints = new Map<string, string>()
  /** Stretching the visible interval: visible turns in a row with nothing new, times stretched. */
  const idle = { turns: 0, steps: 0, newSinceTurn: false }
  /** An event came: `worktree ps` goes first in the next turn's wide slots. */
  let worktreeSoon = false

  let presence: PresenceSource | undefined
  let settings = DEFAULT_SETTINGS
  /** The latest tier: it times the next turn, and off stops reading at once. */
  let tier: Tier = currentTier()
  /**
   * The tier the current (or last) turn started in: its plan, to its end. The bucket takes this tier
   * when the turn starts, but a refresh started later may change it for the turn's remaining reads.
   */
  let turnTier: ReadingTier = tier === 'visible' ? 'visible' : 'hidden'
  /** The tier the bucket refills at: every read takes its token in this tier. */
  let bucketTier: ReadingTier = turnTier
  // Made full on first use, in the tier of that moment: presence and settings are set by then.
  let bucketOrUndefined: TokenBucket | undefined
  const bucket = () => {
    if (bucketOrUndefined === undefined) {
      bucketTier = tier === 'visible' ? 'visible' : 'hidden'
      bucketOrUndefined = createBucket(clock, BUCKETS[bucketTier])
    }
    return bucketOrUndefined
  }
  /** A batch of reads starts: the bucket takes its tier. */
  function bucketTo(next: ReadingTier) {
    bucket().setRate(BUCKETS[next])
    bucketTier = next
  }
  /** When each read of the last 60 s started, oldest first. */
  const started: number[] = []
  let turnStartedAt: number | undefined
  let refreshedAt: number | undefined
  let stopped = false

  /** Milliseconds until a read on a token of the bucket's tier fits in the 60 s before it. */
  function msUntilRoom(): number {
    const now = clock.now()
    while (started.length > 0 && started[0]! < now - WINDOW_MS) started.shift()
    const over = started.length - (WINDOW_LIMIT[bucketTier] - 1)
    return over <= 0 ? 0 : started[over - 1]! + WINDOW_MS + 1 - now
  }

  // --- sleepers, all woken early by any change -------------------------------------------------
  const sleepers = new Set<() => void>()

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      let timer: unknown
      const done = () => {
        if (timer !== undefined) clock.clearTimeout(timer)
        sleepers.delete(done)
        resolve()
      }
      sleepers.add(done)
      if (ms !== Infinity) timer = clock.setTimeout(done, ms)
    })
  }

  function wake() {
    for (const done of [...sleepers]) done()
  }

  // --- the lane: reads run one after another -------------------------------------------------
  let lane: Promise<unknown> = Promise.resolve()

  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = lane.then(fn)
    lane = run.catch(() => undefined)
    return run
  }

  async function readOut(query: Query): Promise<Result> {
    started.push(clock.now())
    try {
      return await reader.read(query)
    } catch {
      return { ok: false, error: { code: 'cli_error', message: 'read failed' } }
    }
  }

  async function read(query: Query, planned: number): Promise<void> {
    const result = await readOut(query)
    const at = clock.now()
    const key = keyOf(query)
    lastRead.set(key, ++reads)
    plannedFor.set(key, planned)
    const print = fingerprint(result)
    const before = fingerprints.get(key)
    fingerprints.set(key, print)
    if (before !== undefined && before !== print) somethingNew()
    if (result.ok) {
      failing.delete(key)
    } else {
      const count = (failing.get(key)?.count ?? 0) + 1
      failing.set(key, { count, until: at + backoffMs(count) })
    }
    for (const cb of listeners) {
      try {
        cb({ query, result, at })
      } catch {
        // A listener's failure is its own; the next read still goes out.
      }
    }
  }

  /** A failing piece of data waits out its backoff, checked again just before each read. */
  const backingOff = (query: Query) => (failing.get(keyOf(query))?.until ?? -Infinity) > clock.now()

  /**
   * Waits for a token and for room in the 60-second window, then reads in the lane, unless the data
   * is backing off by then (no token is taken for it). `stopped` when the scheduler stopped or is off.
   */
  async function readWithToken(query: Query, planned: number): Promise<'read' | 'skipped' | 'stopped'> {
    for (;;) {
      if (!mayRead()) return 'stopped'
      if (backingOff(query)) return 'skipped'
      const wait = Math.max(bucket().msUntilToken(), msUntilRoom())
      if (wait > 0) {
        await sleep(wait)
        continue
      }
      const outcome = await exclusive(async () => {
        if (!mayRead()) return 'stopped'
        if (backingOff(query)) return 'skipped'
        if (msUntilRoom() > 0 || !bucket().tryTake()) return 'wait'
        await read(query, planned)
        return 'read'
      })
      if (outcome !== 'wait') return outcome
    }
  }

  // --- tiers ----------------------------------------------------------------------------------
  function currentTier(): Tier {
    if (settings.demoData) return 'off'
    if (presence?.state() === 'visible') return 'visible'
    return settings.backgroundSeconds === 0 ? 'off' : 'hidden'
  }

  /**
   * Notes the latest tier. The bucket's rate changes only when the next batch of reads starts, a
   * turn or a refresh; there is one bucket, so a turn already going then takes its remaining reads
   * at the new rate too. The 60-second window follows the bucket's tier, read by read.
   */
  function syncTier() {
    const next = currentTier()
    if (next === tier) return
    tier = next
    if (tier === 'visible') somethingNew()
  }

  /**
   * Asked just before every read, in turns and refreshes alike. The latest presence and settings:
   * a panel's last report can expire with nothing else happening, and off stops the reads left.
   */
  function mayRead(): boolean {
    syncTier()
    return !stopped && tier !== 'off'
  }

  /** New content, an event, a refresh or the panel becoming visible: back to the set interval. */
  function somethingNew() {
    idle.turns = 0
    idle.steps = 0
    idle.newSinceTurn = true
  }

  function visibleIntervalMs(): number {
    const base = settings.visibleSeconds * 1_000
    return Math.min(Math.max(base, STRETCH_LIMIT_MS), base * STRETCH ** idle.steps)
  }

  function endTurn() {
    if (turnTier === 'visible' && !idle.newSinceTurn && ++idle.turns >= IDLE_TURNS) {
      idle.turns = 0
      if (visibleIntervalMs() < Math.max(settings.visibleSeconds * 1_000, STRETCH_LIMIT_MS)) idle.steps++
    }
    idle.newSinceTurn = false
  }

  /** When the next turn starts; never while off. */
  function nextTurnAt(now: number): number {
    if (tier === 'off') return Infinity
    if (turnStartedAt === undefined) return now
    return turnStartedAt + (tier === 'visible' ? visibleIntervalMs() : settings.backgroundSeconds * 1_000)
  }

  // --- planning a turn ------------------------------------------------------------------------
  const plannedAt = (query: Query) => plannedFor.get(keyOf(query)) ?? -Infinity
  const lastSeq = (query: Query) => lastRead.get(keyOf(query)) ?? 0

  /** Least recently read first; never-read ones first of all, in the order given. */
  const oldestFirst = (queries: Query[]) =>
    queries.map((q, i) => ({ q, i })).sort((a, b) => lastSeq(a.q) - lastSeq(b.q) || a.i - b.i).map((e) => e.q)

  function planTurn(now: number): Query[] {
    const input = deps.planInput()
    const plan: Query[] = []
    const keys = new Set<string>()
    const add = (query: Query, limit: number) => {
      const key = keyOf(query)
      if (plan.length >= limit || keys.has(key) || backingOff(query)) return
      keys.add(key)
      plan.push(query)
    }

    add(INBOX, READS_PER_TURN)

    // Items: two slots for the urgent bots that can be read now, least recently read first. Each
    // other item slot goes to a bot that is not urgent only if it has gone unread strictly longer
    // than the oldest urgent one left (never read counts as oldest), so an urgent bot is never
    // read later or less often than one that is not. No urgent bots: the slots go round the rest.
    const urgentIds = new Set(input.urgentBotIds)
    const readable = (queries: Query[]) => oldestFirst(queries.filter((q) => !backingOff(q)))
    const urgent = readable(input.urgentBotIds.map(itemQuery))
    const others = readable(input.botIds.filter((id) => !urgentIds.has(id)).map(itemQuery))
    const itemsEnd = plan.length + ITEM_SLOTS
    let u = Math.min(URGENT_SLOTS, urgent.length)
    let o = 0
    for (const query of urgent.slice(0, u)) add(query, itemsEnd)
    while (plan.length < itemsEnd && (u < urgent.length || o < others.length)) {
      const otherIsOlder = o < others.length && (u === urgent.length || lastSeq(others[o]!) < lastSeq(urgent[u]!))
      add(otherIsOlder ? others[o++]! : urgent[u++]!, itemsEnd)
    }

    const soon = worktreeSoon ? [WORKTREE_PS] : []
    worktreeSoon = false
    const periodic = oldestFirst([BOT_LIST, WORKTREE_PS, WORKER_LIST].filter((q) => now - plannedAt(q) >= PERIODIC_MS))
    // The rotation is read only while visible: hidden turns keep the status bar's numbers (8.3).
    const rotating = turnTier === 'visible'
    const rotation = rotating
      ? oldestFirst([
          AUTOMATIONS,
          ...input.botIds.flatMap((bot): Query[] => [
            { kind: 'bot.work.list', bot },
            { kind: 'bot.chats', bot },
          ]),
        ])
      : []
    // The wide slots, plus any item slot there were not enough bots for.
    const chatsChanged = rotating ? input.chatCountChanged.map((bot): Query => ({ kind: 'bot.chats', bot })) : []
    for (const query of [...soon, ...periodic, ...chatsChanged, ...rotation]) add(query, READS_PER_TURN)
    return plan
  }

  /** Urgent reads first (docs/design.md 8.4): mail, bot list, agent status, then items. */
  function refreshPlan(): Query[] {
    const input = deps.planInput()
    const urgentIds = new Set(input.urgentBotIds)
    const others = oldestFirst(input.botIds.filter((id) => !urgentIds.has(id)).map(itemQuery))
    return [INBOX, BOT_LIST, WORKTREE_PS, ...[...urgentIds].map(itemQuery), ...others]
  }

  // --- the loop -------------------------------------------------------------------------------
  async function run() {
    while (!stopped) {
      syncTier()
      const now = clock.now()
      const due = nextTurnAt(now)
      if (now < due) {
        await sleep(due - now)
        continue
      }
      turnStartedAt = now
      turnTier = tier === 'visible' ? 'visible' : 'hidden' // not off: an off tier has no next turn
      bucketTo(turnTier)
      for (const query of planTurn(now)) {
        if ((await readWithToken(query, now)) === 'stopped') break
      }
      endTurn()
    }
  }

  // Started after the caller has had a chance to set presence and settings.
  const loop = Promise.resolve().then(run)

  return {
    setPresence(source) {
      presence = source
      syncTier()
      wake()
    },
    setSettings(next) {
      settings = normalize(next)
      syncTier()
      wake()
    },
    refreshNow() {
      syncTier()
      if (stopped || tier === 'off') return { started: false }
      const now = clock.now()
      if (refreshedAt !== undefined && now - refreshedAt < REFRESH_COOLDOWN_MS) {
        return { started: false, retryAfterMs: refreshedAt + REFRESH_COOLDOWN_MS - now }
      }
      refreshedAt = now
      somethingNew()
      // A refresh starts a batch of reads, so the bucket takes the tier of this moment first.
      bucketTo(tier)
      // As many reads as there are tokens now; data backing off is skipped when its turn comes.
      // A read waits for room in the 60-second window, and stops there if reading stops meanwhile.
      let budget = Math.min(REFRESH_MAX_READS, bucket().available())
      const queries = refreshPlan()
      exclusive(async () => {
        for (const query of queries) {
          if (budget === 0 || !mayRead()) return
          if (backingOff(query)) continue
          for (let wait = msUntilRoom(); wait > 0; wait = msUntilRoom()) {
            await sleep(wait)
            if (!mayRead()) return
          }
          if (backingOff(query)) continue
          if (!bucket().tryTake()) return
          budget--
          await read(query, now)
        }
      }).catch(() => undefined)
      wake()
      return { started: true }
    },
    async readNow(query) {
      const mayReadNow = () => mayRead() && msUntilRoom() === 0 && bucket().available() > 0
      if (!mayReadNow()) return null
      return await exclusive(async () => (mayReadNow() && bucket().tryTake() ? await readOut(query) : null))
    },
    notifyEvent() {
      worktreeSoon = true
      somethingNew()
      wake()
    },
    async stop() {
      stopped = true
      wake()
      await Promise.all([loop, lane])
    },
    onRaw(cb) {
      listeners.push(cb)
    },
  }
}
