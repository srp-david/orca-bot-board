import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createScheduler, type PlanInput, type SchedulerSettings } from '../src/schedule/scheduler.ts'
import {
  bots,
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
