import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBucket } from '../src/schedule/bucket.ts'

function fakeNow(start = 1_790_000_000_000) {
  let t = start
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms
    },
  }
}

/** Takes tokens until the bucket refuses, and returns how many it gave. */
function drain(bucket: { tryTake(): boolean }): number {
  let taken = 0
  while (bucket.tryTake()) taken++
  return taken
}

test('a new bucket holds its full capacity and gives no more', () => {
  const clock = fakeNow()
  const bucket = createBucket(clock, { perMinute: 20, capacity: 12 })
  assert.equal(drain(bucket), 12)
  assert.equal(bucket.tryTake(), false)
})

test('an empty bucket refills at its rate: 20 a minute is one token every 3 seconds', () => {
  const clock = fakeNow()
  const bucket = createBucket(clock, { perMinute: 20, capacity: 12 })
  drain(bucket)
  clock.advance(2_999)
  assert.equal(bucket.tryTake(), false)
  assert.equal(bucket.msUntilToken(), 1)
  clock.advance(1)
  assert.equal(bucket.msUntilToken(), 0)
  assert.equal(bucket.tryTake(), true)
  assert.equal(bucket.tryTake(), false)
  clock.advance(60_000)
  assert.equal(drain(bucket), 12, 'a minute of refill stops at the capacity, not 20')
})

test('six a minute refills one token every 10 seconds, exactly, for an hour', () => {
  const clock = fakeNow()
  const bucket = createBucket(clock, { perMinute: 6, capacity: 6 })
  let taken = drain(bucket)
  for (let s = 1; s <= 3_600; s++) {
    clock.advance(1_000)
    taken += drain(bucket)
  }
  // 6 to start with, then one per 10 seconds for 3600 seconds
  assert.equal(taken, 6 + 360)
})

test('setRate keeps the tokens already gathered but never more than the new capacity', () => {
  const clock = fakeNow()
  const bucket = createBucket(clock, { perMinute: 20, capacity: 12 })
  bucket.setRate({ perMinute: 6, capacity: 6 })
  assert.equal(drain(bucket), 6)

  const other = createBucket(clock, { perMinute: 20, capacity: 12 })
  for (let i = 0; i < 10; i++) other.tryTake()
  other.setRate({ perMinute: 6, capacity: 6 })
  assert.equal(drain(other), 2, 'two were left, the new capacity does not add any')
})

test('setRate counts the refill before the change at the old rate and after it at the new one', () => {
  const clock = fakeNow()
  const bucket = createBucket(clock, { perMinute: 6, capacity: 6 })
  drain(bucket)
  clock.advance(5_000) // half a token at 6 a minute
  bucket.setRate({ perMinute: 20, capacity: 12 })
  clock.advance(1_500) // half a token at 20 a minute
  assert.equal(bucket.tryTake(), true)
  assert.equal(bucket.tryTake(), false)
})

test('available() counts whole tokens only', () => {
  const clock = fakeNow()
  const bucket = createBucket(clock, { perMinute: 20, capacity: 12 })
  drain(bucket)
  clock.advance(7_000) // two and a third tokens
  assert.equal(bucket.available(), 2)
})
