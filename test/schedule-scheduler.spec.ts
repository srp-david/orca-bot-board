import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createScheduler, type PlanInput, type SchedulerSettings } from '../src/schedule/scheduler.ts'
import {
  bots,
  isKind,
  MINUTE,
  SECOND,
  START,
  type Call,
  createFakeClock,
  createFakeReader,
  fixedPresence,
  HOUR,
  maxInAnyMinute,
  perMinuteOverHour,
  type Respond,
} from './schedule-fakes.ts'

type Setup = {
  botCount: number
  urgent?: number[]
  presence?: 'visible' | 'hidden'
  settings?: SchedulerSettings
  respond?: Respond
  delayMs?: number
}

function setup({ botCount, urgent = [], presence = 'visible', settings, respond, delayMs }: Setup) {
  const clock = createFakeClock()
  const reader = createFakeReader(clock, { respond, delayMs })
  const ids = bots(botCount)
  const input: PlanInput = {
    botIds: ids,
    urgentBotIds: urgent.map((n) => ids[n - 1]!),
    chatCountChanged: [],
  }
  const scheduler = createScheduler({ clock, reader, planInput: () => input })
  const source = fixedPresence(presence)
  scheduler.setPresence(source)
  if (settings !== undefined) scheduler.setSettings(settings)
  return { clock, reader, scheduler, input, presence: source }
}

// --- AC-1: calls per minute, whatever the number of bots --------------------------------------

for (const botCount of [1, 7, 50, 200]) {
  test(`visible, ${botCount} bots: an hour stays within 32 in any 60 s and 20 a minute, and does read`, async () => {
    const { clock, reader, scheduler } = setup({ botCount, urgent: botCount >= 7 ? [3, 5] : [] })
    await clock.advance(HOUR)
    await scheduler.stop()
    assert.ok(maxInAnyMinute(reader.calls) <= 32, `max in 60 s: ${maxInAnyMinute(reader.calls)}`)
    const average = perMinuteOverHour(reader.calls)
    assert.ok(average <= 20, `average per minute: ${average}`)
    assert.ok(average >= 15, `average per minute: ${average}`)
  })

  test(`hidden, ${botCount} bots: an hour stays within 12 in any 60 s and 6 a minute, and does read`, async () => {
    const { clock, reader, scheduler } = setup({ botCount, presence: 'hidden' })
    await clock.advance(HOUR)
    await scheduler.stop()
    assert.ok(maxInAnyMinute(reader.calls) <= 12, `max in 60 s: ${maxInAnyMinute(reader.calls)}`)
    const average = perMinuteOverHour(reader.calls)
    assert.ok(average <= 6, `average per minute: ${average}`)
    assert.ok(average >= 5, `average per minute: ${average}`)
  })
}

// --- AC-2: the off tier, demo data, and moving between tiers ----------------------------------

const DEFAULTS: SchedulerSettings = { visibleSeconds: 20, backgroundSeconds: 60, demoData: false }

/** Seconds from the start at which the inbox was read: one per turn. */
const turnTimes = (calls: readonly Call[]) => calls.filter(isKind('orchestration.inbox')).map((c) => (c.at - START) / SECOND)

test('demo data reads nothing, visible or hidden, for an hour', async () => {
  for (const presence of ['visible', 'hidden'] as const) {
    const { clock, reader, scheduler } = setup({ botCount: 7, presence, settings: { ...DEFAULTS, demoData: true } })
    await clock.advance(HOUR)
    assert.equal(scheduler.refreshNow().started, false)
    await clock.advance(MINUTE)
    await scheduler.stop()
    assert.equal(reader.calls.length, 0)
  }
})

test('backgroundSeconds 0 reads nothing while hidden, but still reads while visible', async () => {
  const off = setup({ botCount: 7, presence: 'hidden', settings: { ...DEFAULTS, backgroundSeconds: 0 } })
  await off.clock.advance(HOUR)
  assert.equal(off.scheduler.refreshNow().started, false)
  await off.scheduler.stop()
  assert.equal(off.reader.calls.length, 0)

  const on = setup({ botCount: 7, presence: 'visible', settings: { ...DEFAULTS, backgroundSeconds: 0 } })
  await on.clock.advance(MINUTE)
  await on.scheduler.stop()
  assert.deepEqual(turnTimes(on.reader.calls), [0, 20, 40, 60])
})

test('a tier change applies from the next turn: its interval and its bucket', async () => {
  const { clock, reader, scheduler, presence } = setup({ botCount: 7, presence: 'hidden' })
  await clock.advance(30 * SECOND)
  presence.value = 'visible' // seen when the next turn starts, at 60 s
  await clock.advance(75 * SECOND) // to 105 s
  presence.value = 'hidden' // the visible turn due at 120 s becomes a hidden one at 160 s
  await clock.advance(125 * SECOND) // to 230 s
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), [0, 60, 80, 100, 160, 220])
  const visibleTurns = reader.calls.filter((c) => c.at >= START + 60 * SECOND && c.at < START + 120 * SECOND)
  assert.equal(visibleTurns.length, 18, 'three visible turns of six')
})

test('leaving demo data starts reading again at once', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7, settings: { ...DEFAULTS, demoData: true } })
  await clock.advance(10 * MINUTE)
  scheduler.setSettings(DEFAULTS)
  await clock.advance(SECOND)
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), [600])
})

test('settings set the turn intervals; 1 to 59 background seconds count as 60, out of range is the default', async () => {
  const cases: [Partial<SchedulerSettings>, 'visible' | 'hidden', number[]][] = [
    [{ visibleSeconds: 30 }, 'visible', [0, 30, 60, 90, 120]],
    [{ visibleSeconds: 14 }, 'visible', [0, 20, 40, 60, 80, 100, 120]],
    [{ visibleSeconds: 121 }, 'visible', [0, 20, 40, 60, 80, 100, 120]],
    [{ backgroundSeconds: 1 }, 'hidden', [0, 60, 120]],
    [{ backgroundSeconds: 59 }, 'hidden', [0, 60, 120]],
    [{ backgroundSeconds: 90 }, 'hidden', [0, 90]],
    [{ backgroundSeconds: 601 }, 'hidden', [0, 60, 120]],
    [{ backgroundSeconds: -1 }, 'hidden', [0, 60, 120]],
  ]
  for (const [change, presence, expected] of cases) {
    const { clock, reader, scheduler } = setup({ botCount: 7, presence, settings: { ...DEFAULTS, ...change } })
    await clock.advance(2 * MINUTE)
    await scheduler.stop()
    assert.deepEqual(turnTimes(reader.calls), expected, JSON.stringify(change))
  }
})
