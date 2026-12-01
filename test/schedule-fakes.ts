// Fakes for the Scheduler tests: a clock whose timers run only when a test advances it, and a
// Reader that answers through that clock and records every call.
import { setImmediate as tick } from 'node:timers/promises'
import type { Query } from '../src/reader/allowlist.ts'
import type { Result } from '../src/reader/orca-reader.ts'
import type { PresenceState } from '../src/schedule/presence.ts'

export const START = 1_790_000_000_000
export const SECOND = 1_000
export const MINUTE = 60_000
export const HOUR = 3_600_000

/** Demo-shaped bot id (docs/design.md 12.4). */
export const botId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

export const bots = (count: number): string[] => Array.from({ length: count }, (_, i) => botId(i + 1))

export type FakeClock = ReturnType<typeof createFakeClock>

export function createFakeClock(start = START) {
  let t = start
  let seq = 0
  const timers = new Map<number, { at: number; cb: () => void }>()

  /** Lets every promise the last timer started settle, including chains of them. */
  const settle = async () => {
    await tick()
    await tick()
  }

  return {
    now: () => t,
    setTimeout(cb: () => void, ms: number): unknown {
      const id = ++seq
      timers.set(id, { at: t + Math.max(0, ms), cb })
      return id
    },
    clearTimeout(handle: unknown) {
      timers.delete(handle as number)
    },
    pending: () => timers.size,
    /** Runs every timer due in the next `ms`, in time order, letting promises settle after each. */
    async advance(ms: number) {
      const end = t + ms
      await settle()
      for (;;) {
        let nextId: number | undefined
        for (const [id, timer] of timers) {
          if (timer.at > end) continue
          if (nextId === undefined || timer.at < timers.get(nextId)!.at) nextId = id
        }
        if (nextId === undefined) break
        const timer = timers.get(nextId)!
        timers.delete(nextId)
        t = timer.at
        timer.cb()
        await settle()
      }
      t = end
      await settle()
    },
  }
}

export type Call = { query: Query; at: number }

export type Respond = (query: Query, callNumber: number) => Result

/** Every answer differs from the one before, so the board never looks idle. */
export const changingData: Respond = (_query, n) => ({ ok: true, data: { n } })

export const steadyData: Respond = () => ({ ok: true, data: { items: [] } })

export function createFakeReader(clock: FakeClock, options: { delayMs?: number; respond?: Respond } = {}) {
  const calls: Call[] = []
  let inFlight = 0
  let maxInFlight = 0
  const respond = options.respond ?? changingData
  return {
    calls,
    inFlight: () => inFlight,
    maxInFlight: () => maxInFlight,
    async read(query: Query): Promise<Result> {
      calls.push({ query, at: clock.now() })
      const n = calls.length
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        if (options.delayMs !== undefined) {
          await new Promise<void>((resolve) => clock.setTimeout(resolve, options.delayMs!))
        }
        return respond(query, n)
      } finally {
        inFlight--
      }
    },
  }
}

/** The most calls in any closed 60-second window [t, t + 60 s]. */
export function maxInAnyMinute(calls: readonly Call[]): number {
  const times = calls.map((c) => c.at).sort((a, b) => a - b)
  let most = 0
  let j = 0
  for (let i = 0; i < times.length; i++) {
    if (j < i) j = i
    while (j + 1 < times.length && times[j + 1]! - times[i]! <= MINUTE) j++
    most = Math.max(most, j - i + 1)
  }
  return most
}

/** Calls in [from, from + 1 h), per minute. */
export function perMinuteOverHour(calls: readonly Call[], from = START): number {
  return calls.filter((c) => c.at >= from && c.at < from + HOUR).length / 60
}

export const isKind = (kind: Query['kind']) => (c: Call) => c.query.kind === kind

export const botOf = (c: Call): string | undefined => ('bot' in c.query ? c.query.bot : undefined)

/** A presence that is whatever the test says. */
export function fixedPresence(state: 'visible' | 'hidden') {
  const source = { value: state, state: () => source.value }
  return source
}

/** A read, and the tier of the bucket it took its token from. */
export type TokenRead = { at: number; tier: PresenceState }

/**
 * Which bucket each read takes its token from (design 8.2): the bucket takes the tier of the moment
 * a batch of reads starts, a turn or a refresh, and every read from then on takes from it until the
 * next batch starts. The Scheduler asks for its plan input as a batch starts, so a test calls
 * `batchStarted` from `planInput` and `read` from its Reader, each as it happens.
 */
export function tokenTiers(clock: FakeClock, presence: { state(): PresenceState }) {
  let tier: PresenceState | undefined
  const batches: TokenRead[] = []
  const reads: TokenRead[] = []
  return {
    batches,
    reads,
    batchStarted() {
      tier = presence.state()
      batches.push({ at: clock.now(), tier })
    },
    read() {
      if (tier === undefined) throw new Error('a read before any batch started')
      reads.push({ at: clock.now(), tier })
    },
  }
}

/**
 * For the limit of any 60 s (design 8.2), set by the bucket each read took its token from: 12 when
 * every read in it took a hidden token, otherwise 32. The most reads in any closed window
 * [t, t + 60 s], and the most in any such window whose reads all took hidden tokens.
 */
export function mostInAnyMinute(reads: readonly TokenRead[]): { any: number; hiddenOnly: number } {
  const sorted = [...reads].sort((a, b) => a.at - b.at)
  let any = 0
  let hiddenOnly = 0
  for (let i = 0; i < sorted.length; i++) {
    let j = i
    let hidden = 0
    while (j < sorted.length && sorted[j]!.at - sorted[i]!.at <= MINUTE) {
      if (sorted[j]!.tier === 'hidden' && hidden === j - i) hidden++
      j++
    }
    any = Math.max(any, j - i)
    hiddenOnly = Math.max(hiddenOnly, hidden)
  }
  return { any, hiddenOnly }
}
