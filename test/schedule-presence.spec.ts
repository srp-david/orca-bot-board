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

test('a panel that reports makes the board visible until 45 seconds pass without a report', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a')
  assert.equal(presence.state(), 'visible')
  clock.advance(45_000)
  assert.equal(presence.state(), 'visible', 'exactly 45 seconds is still recent')
  clock.advance(1)
  assert.equal(presence.state(), 'hidden', 'more than 45 seconds without a report is not visible')
})

test('a heartbeat every 15 seconds keeps the board visible, with no input needed', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  for (let i = 0; i < 20; i++) {
    presence.report('panel-a')
    clock.advance(15_000)
    assert.equal(presence.state(), 'visible')
  }
})

test('with several panels, each expires on its own; one recent report is enough', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a')
  clock.advance(30_000)
  presence.report('panel-b')
  clock.advance(15_001) // panel-a last reported 45.001 s ago, panel-b 15.001 s ago
  assert.equal(presence.state(), 'visible', 'panel-b still counts')
  clock.advance(30_000) // panel-b last reported 45.001 s ago
  assert.equal(presence.state(), 'hidden', 'both have expired')
  presence.report('panel-c')
  assert.equal(presence.state(), 'visible')
})

test('a panel that went silent and reports again counts again', () => {
  const clock = fakeNow()
  const presence = createPresence(clock)
  presence.report('panel-a')
  clock.advance(60_000)
  assert.equal(presence.state(), 'hidden')
  presence.report('panel-a')
  assert.equal(presence.state(), 'visible')
})
