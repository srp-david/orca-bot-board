import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPresence } from '../src/schedule/presence.ts'

function fakeNow(start = 1_790_000_000_000) {
  let t = start
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms
    },
  }
}

test('with no panel ever heard from, the board is hidden', () => {
  const presence = createPresence(fakeNow())
  assert.equal(presence.state(), 'hidden')
})

test('an active panel makes the board visible until 45 seconds pass without news from it', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a', true)
  assert.equal(presence.state(), 'visible')
  clock.advance(45_000)
  assert.equal(presence.state(), 'visible', 'exactly 45 seconds is still recent')
  clock.advance(1)
  assert.equal(presence.state(), 'hidden', 'more than 45 seconds without news is closed')
})

test('news that keeps coming every 15 seconds keeps an active panel visible', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  for (let i = 0; i < 20; i++) {
    presence.report('panel-a', true)
    clock.advance(15_000)
    assert.equal(presence.state(), 'visible')
  }
})

test('panels that report but are all inactive leave the board hidden', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a', false)
  presence.report('panel-b', false)
  assert.equal(presence.state(), 'hidden')
})

test('the latest report of a panel replaces its earlier one', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a', true)
  clock.advance(5_000)
  presence.report('panel-a', false)
  assert.equal(presence.state(), 'hidden')
  presence.report('panel-a', true)
  assert.equal(presence.state(), 'visible')
})

test('with several panels, one active panel heard from in the last 45 seconds is enough', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a', true)
  clock.advance(30_000)
  presence.report('panel-b', false)
  assert.equal(presence.state(), 'visible')
  clock.advance(15_001) // panel-a last heard 45.001 s ago, panel-b 15.001 s ago
  assert.equal(presence.state(), 'hidden', 'the stale active panel no longer counts')
  presence.report('panel-c', true)
  assert.equal(presence.state(), 'visible')
})

test('a panel that went silent and comes back counts again', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a', true)
  clock.advance(60_000)
  assert.equal(presence.state(), 'hidden')
  presence.report('panel-a', true)
  assert.equal(presence.state(), 'visible')
})
