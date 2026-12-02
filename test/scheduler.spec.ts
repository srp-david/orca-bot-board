// A read the person asked for (docs/design.md 8.1, 8.4): one token, the same window, the same lane.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Query } from '../src/reader/allowlist.ts'
import type { Result } from '../src/reader/orca-reader.ts'
import { createScheduler, type RawRead } from '../src/schedule/scheduler.ts'
import {
  HOUR,
  SECOND,
  START,
  bots,
  createFakeClock,
  createFakeReader,
  fixedPresence,
  isKind,
  maxInAnyMinute,
  type Respond,
} from './schedule-fakes.ts'

const SHOW: Query = { kind: 'bot.item.show', item: '7' }
const isShow = isKind('bot.item.show')
const FAILED: Result = { ok: false, error: { code: 'cli_error', message: 'no' } }

type Setup = { presence?: 'visible' | 'hidden'; botCount?: number; backgroundSeconds?: number; demoData?: boolean; respond?: Respond; delayMs?: number }

function setup({ presence = 'visible', botCount = 2, backgroundSeconds = 60, demoData = false, respond, delayMs }: Setup = {}) {
  const clock = createFakeClock()
  const reader = createFakeReader(clock, { respond, delayMs })
  const scheduler = createScheduler({
    clock, reader, planInput: () => ({ botIds: bots(botCount), urgentBotIds: [], chatCountChanged: [] }),
  })
  scheduler.setPresence(fixedPresence(presence))
  scheduler.setSettings({ visibleSeconds: 20, backgroundSeconds, demoData })
  return { clock, reader, scheduler }
}

type Setted = ReturnType<typeof setup>

const ask = async ({ clock, scheduler }: Setted) => {
  const answer = scheduler.readNow(SHOW)
  await clock.advance(0)
  return await answer
}

test('readNow reads once, with a token of the bucket, and answers what was read', async () => {
  const s = setup()
  await s.clock.advance(0)
  const before = s.reader.calls.length
  assert.deepEqual(await ask(s), { ok: true, data: { n: before + 1 } })
  assert.deepEqual(s.reader.calls.slice(before).map((c) => c.query), [SHOW])
  await s.scheduler.stop()
})

test('readNow tells a failed read as it is, and does not hold back the next one', async () => {
  const s = setup({ respond: (query) => (query.kind === 'bot.item.show' ? FAILED : { ok: true, data: {} }) })
  await s.clock.advance(0)
  assert.deepEqual(await ask(s), FAILED)
  assert.deepEqual(await ask(s), FAILED)
  assert.equal(s.reader.calls.filter(isShow).length, 2)
  await s.scheduler.stop()
})

test('a Reader that throws is a failed read', async () => {
  const s = setup()
  await s.clock.advance(0)
  s.reader.read = () => Promise.reject(new Error('broken'))
  assert.equal((await ask(s))?.ok, false)
  await s.scheduler.stop()
})

test('without a token readNow reads nothing and answers null at once; a token later it reads', async () => {
  const s = setup()
  await s.clock.advance(0)
  let read = 0
  while ((await ask(s)) !== null) read++
  assert.ok(read > 0)
  const calls = s.reader.calls.length
  assert.equal(await ask(s), null)
  assert.equal(s.reader.calls.length, calls)
  await s.clock.advance(3 * SECOND)
  assert.notEqual(await ask(s), null)
  await s.scheduler.stop()
})

test('an hour of asking again and again stays within the limits the turns keep', async () => {
  for (const [presence, limit, perMinute] of [['visible', 32, 20], ['hidden', 12, 6]] as const) {
    const s = setup({ presence, botCount: 50 })
    for (let at = 0; at < HOUR; at += SECOND) {
      void s.scheduler.readNow(SHOW)
      await s.clock.advance(SECOND)
    }
    assert.ok(s.reader.calls.some(isShow))
    assert.ok(maxInAnyMinute(s.reader.calls) <= limit, `${presence}: ${maxInAnyMinute(s.reader.calls)}`)
    const inAnHour = s.reader.calls.filter((c) => c.at < START + HOUR).length
    assert.ok(inAnHour <= perMinute * 60 + limit, `${presence}: ${inAnHour}`)
    await s.scheduler.stop()
  }
})

test('a window that is full refuses at once too, even with tokens in the bucket', async () => {
  const s = setup({ botCount: 50 })
  await s.clock.advance(60 * SECOND)
  s.scheduler.setPresence(fixedPresence('hidden'))
  s.scheduler.refreshNow() // the bucket is hidden now: 12 in 60 s, and the visible turns read more
  let answer: Result | null | undefined
  void s.scheduler.readNow(SHOW).then((result) => (answer = result))
  await s.clock.advance(0)
  assert.equal(answer, null)
  assert.equal(s.reader.calls.filter(isShow).length, 0)
  let later: Result | null = null
  for (let i = 0; i < 180 && later === null; i++) {
    await s.clock.advance(SECOND)
    later = await ask(s)
  }
  assert.notEqual(later, null, 'it reads again once there is room')
  await s.scheduler.stop()
})

test('it waits for the read going on: two reads never run at once', async () => {
  const s = setup({ delayMs: 2 * SECOND })
  await s.clock.advance(SECOND)
  assert.equal(s.reader.inFlight(), 1)
  const answer = s.scheduler.readNow(SHOW)
  await s.clock.advance(0)
  assert.equal(s.reader.calls.filter(isShow).length, 0)
  await s.clock.advance(30 * SECOND)
  assert.equal((await answer)?.ok, true)
  assert.equal(s.reader.calls.filter(isShow).length, 1)
  assert.equal(s.reader.maxInFlight(), 1)
  const stopping = s.scheduler.stop()
  await s.clock.advance(10 * SECOND)
  await stopping
})

test('while off or stopped nothing is read', async () => {
  for (const off of [{ demoData: true }, { presence: 'hidden', backgroundSeconds: 0 }] as const) {
    const s = setup(off)
    await s.clock.advance(0)
    assert.equal(await ask(s), null)
    assert.deepEqual(s.reader.calls, [])
    await s.scheduler.stop()
  }
  const s = setup()
  await s.clock.advance(0)
  await s.scheduler.stop()
  const calls = s.reader.calls.length
  assert.equal(await ask(s), null)
  assert.equal(s.reader.calls.length, calls)
})

test('stopping waits for a read going on, and drops one still waiting its turn', async () => {
  const s = setup({ delayMs: 2 * SECOND })
  await s.clock.advance(SECOND)
  const waiting = s.scheduler.readNow(SHOW)
  const stopping = s.scheduler.stop()
  await s.clock.advance(10 * SECOND)
  await stopping
  assert.equal(await waiting, null)
  assert.equal(s.reader.calls.filter(isShow).length, 0)
})

test('what the person asked for is not a turn: no listener hears of it', async () => {
  const s = setup({ respond: () => ({ ok: true, data: {} }) })
  const heard: RawRead[] = []
  s.scheduler.onRaw((read) => heard.push(read))
  await s.clock.advance(0)
  const before = heard.length
  assert.notEqual(await ask(s), null)
  assert.equal(heard.length, before)
  await s.scheduler.stop()
})
