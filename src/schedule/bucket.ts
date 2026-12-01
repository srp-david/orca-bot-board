// Token bucket (docs/design.md 8.1, 8.2): every read takes one token, so in any 60 seconds no more
// than `capacity + perMinute` reads go out, whatever the number of bots.

export type BucketRate = { perMinute: number; capacity: number }

export type TokenBucket = {
  /** Takes one token if there is one. */
  tryTake(): boolean
  /** Whole tokens there now. */
  available(): number
  /** Milliseconds until one token is there; 0 when there is one now. */
  msUntilToken(): number
  /** Refills up to now at the old rate, then keeps those tokens up to the new capacity. */
  setRate(rate: BucketRate): void
}

// Tokens are counted in sixty-thousandths, so a rate per minute is a whole number of units per
// millisecond and an hour of refill adds up exactly.
const UNITS_PER_TOKEN = 60_000

/** A bucket that starts full. */
export function createBucket(clock: { now(): number }, initial: BucketRate): TokenBucket {
  let rate = initial
  let units = rate.capacity * UNITS_PER_TOKEN
  let at = clock.now()

  const refill = () => {
    const now = clock.now()
    units = Math.min(rate.capacity * UNITS_PER_TOKEN, units + (now - at) * rate.perMinute)
    at = now
  }

  return {
    tryTake() {
      refill()
      if (units < UNITS_PER_TOKEN) return false
      units -= UNITS_PER_TOKEN
      return true
    },
    available() {
      refill()
      return Math.floor(units / UNITS_PER_TOKEN)
    },
    msUntilToken() {
      refill()
      const missing = UNITS_PER_TOKEN - units
      return missing <= 0 ? 0 : Math.ceil(missing / rate.perMinute)
    },
    setRate(next) {
      refill()
      rate = next
      units = Math.min(rate.capacity * UNITS_PER_TOKEN, units)
    },
  }
}
