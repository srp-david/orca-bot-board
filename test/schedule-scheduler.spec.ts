import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Query } from '../src/reader/allowlist.ts'
import type { Result } from '../src/reader/orca-reader.ts'
import { createPresence } from '../src/schedule/presence.ts'
import { createScheduler, type PlanInput, type RawRead, type SchedulerSettings } from '../src/schedule/scheduler.ts'
import {
  botId,
  botOf,
  bots,
  changingData,
  isKind,
  MINUTE,
  SECOND,
  START,
  type Call,
  type FakeClock,
  createFakeClock,
  createFakeReader,
  fixedPresence,
  HOUR,
  maxInAnyMinute,
  perMinuteOverHour,
  steadyData,
  type Respond,
  type TokenRead,
  mostInAnyMinute,
  tokenTiers,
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

test('a panel reporting during a hidden turn leaves that turn on the hidden bucket', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 50, presence: 'hidden' })
  const presence = createPresence(clock)
  scheduler.setPresence(presence)
  // The refresh takes all six hidden tokens at 0 s; the first turn, also at 0 s, waits for one,
  // and the hidden bucket gives the next one at 10 s.
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(SECOND)
  presence.report('panel-a')
  scheduler.setPresence(presence)
  await clock.advance(15 * SECOND)
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), [0, 10])
})

/**
 * Design 8.2: a tier change reaches the bucket only when the next batch of reads starts, and from
 * then on the turn in progress takes its remaining reads from that same bucket.
 *
 * 7 bots, 2 urgent, visible every 120 s so the first turn is the only one before 70 s. At 0 s a
 * refresh takes all six hidden tokens and the first turn, hidden, waits for each of its reads: one
 * every 10 s (6 a minute). At 31 s a panel reports, and with `refresh` a refresh starts as well.
 * With `slowFirstRead` the turn's first read, the inbox at 10 s, takes until 33.1 s.
 */
async function reportDuringHiddenTurn({ refresh, slowFirstRead }: { refresh: boolean; slowFirstRead: boolean }) {
  const clock = createFakeClock()
  const presence = createPresence(clock)
  const tiers = tokenTiers(clock, presence)
  const fake = createFakeReader(clock)
  const reader = {
    calls: fake.calls,
    async read(query: Query): Promise<Result> {
      tiers.read()
      const slow = slowFirstRead && clock.now() === START + 10 * SECOND
      const result = await fake.read(query)
      if (slow) await new Promise<void>((resolve) => clock.setTimeout(resolve, 23_100))
      return result
    },
  }
  const ids = bots(7)
  const input: PlanInput = { botIds: ids, urgentBotIds: ids.slice(0, 2), chatCountChanged: [] }
  const planInput = () => {
    tiers.batchStarted()
    return input
  }
  const scheduler = createScheduler({ clock, reader, planInput })
  scheduler.setPresence(presence)
  scheduler.setSettings({ visibleSeconds: 120, backgroundSeconds: 600, demoData: false })
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(31 * SECOND)
  presence.report('panel-a')
  scheduler.setPresence(presence)
  if (refresh) assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(39 * SECOND) // to 70 s
  return { clock, reader, scheduler, presence, tiers }
}

const secondsAndKinds = (calls: readonly Call[]) => calls.map((c) => `${(c.at - START) / SECOND} ${c.query.kind}`)

for (const slowFirstRead of [false, true]) {
  const slowly = slowFirstRead ? ', its first read slow' : ''
  test(`a panel reporting during a hidden turn${slowly}, with no refresh: the turn keeps the hidden rate to its end`, async () => {
    const s = await reportDuringHiddenTurn({ refresh: false, slowFirstRead })
    await s.scheduler.stop()
    const turn = s.reader.calls.slice(6)
    // One token every 10 s from 0 s: the slow inbox holds back the reads of 20 and 30 s, which then
    // take the two tokens saved by 33.1 s; the rest come at 40, 50 and 60 s, as without the report.
    const expected = slowFirstRead ? [10, 33.1, 33.1, 40, 50, 60] : [10, 20, 30, 40, 50, 60]
    assert.deepEqual(secondsOf(turn), expected)
  })

  test(`a panel reporting during a hidden turn${slowly}, then a refresh: the turn's remaining reads take the visible rate, within 32 in any 60 s and the hour's total`, async () => {
    const s = await reportDuringHiddenTurn({ refresh: true, slowFirstRead })
    const first70 = [...s.reader.calls]
    if (slowFirstRead) {
      // 2.1 tokens saved from 10 to 31 s at 6 a minute, 0.7 more by 33.1 s at 20 a minute: the
      // refresh reads two, then the turn reads on, one token every 3 s from 33.7 s.
      assert.deepEqual(secondsAndKinds(first70.slice(6)), [
        '10 orchestration.inbox',
        '33.1 orchestration.inbox',
        '33.1 bot.list',
        '33.7 bot.item.list',
        '36.7 bot.item.list',
        '39.7 bot.item.list',
        '42.7 bot.list',
        '45.7 worktree.ps',
      ])
    } else {
      // 0.1 token saved from 30 to 31 s: the refresh reads nothing, and the turn takes one token
      // every 3 s (20 a minute) from 33.7 s instead of one every 10 s from 40 s.
      assert.deepEqual(secondsOf(first70.slice(6)), [10, 20, 30, 33.7, 36.7, 39.7])
    }
    // The refresh at 31 s turns the bucket visible: every read before it took a hidden token, every
    // one after it a visible token. The limit of a 60 s follows the tokens its reads took.
    const beforeRefresh = s.tiers.reads.filter((r) => r.at < START + 31 * SECOND)
    const afterRefresh = s.tiers.reads.filter((r) => r.at > START + 31 * SECOND)
    assert.equal(beforeRefresh.length, slowFirstRead ? 7 : 9)
    assert.ok(beforeRefresh.every((r) => r.tier === 'hidden'))
    assert.ok(afterRefresh.length > 0 && afterRefresh.every((r) => r.tier === 'visible'))
    const so70 = mostInAnyMinute(s.tiers.reads)
    assert.ok(so70.hiddenOnly <= WINDOW_LIMIT.hidden, `most in 60 s of hidden tokens only: ${so70.hiddenOnly}`)
    assert.ok(so70.any <= WINDOW_LIMIT.visible, `most in 60 s: ${so70.any}`)
    // Visible from then on: the panel reports every 15 s and refreshes every 30 s, to an hour.
    for (let at = 75 * SECOND; at < HOUR; at += 15 * SECOND) {
      await s.clock.advance(5 * SECOND)
      s.presence.report('panel-a')
      s.scheduler.setPresence(s.presence)
      if (at % (30 * SECOND) === 0) s.scheduler.refreshNow()
      await s.clock.advance(10 * SECOND)
    }
    await s.scheduler.stop()
    const hour = s.reader.calls.filter((c) => c.at < START + HOUR)
    assert.ok(maxInAnyMinute(s.reader.calls) <= WINDOW_LIMIT.visible, `max in 60 s: ${maxInAnyMinute(s.reader.calls)}`)
    assert.ok(hour.length <= HOUR_LIMIT.visible, `calls in the hour: ${hour.length}`)
    assert.ok(hour.length >= 15 * 60, `calls in the hour: ${hour.length}`)
  })
}

test('turning off or to demo data in the middle of a turn stops its remaining reads at once', async () => {
  const hidden = setup({ botCount: 50, presence: 'hidden' })
  hidden.scheduler.refreshNow() // all six tokens; the first turn waits for the next
  await hidden.clock.advance(SECOND)
  hidden.scheduler.setSettings({ ...DEFAULTS, backgroundSeconds: 0 })
  await hidden.clock.advance(10 * MINUTE)
  await hidden.scheduler.stop()
  assert.equal(hidden.reader.calls.length, 6, 'only the refresh')

  const slow = setup({ botCount: 50, delayMs: 5_000 })
  await slow.clock.advance(SECOND) // the turn's first read is in the Reader until 5 s
  slow.scheduler.setSettings({ ...DEFAULTS, demoData: true })
  await slow.clock.advance(10 * MINUTE)
  await slow.scheduler.stop()
  assert.equal(slow.reader.calls.length, 1, 'only the read that was in the Reader')
})

/**
 * 50 bots, 5 urgent, a Reader taking 0.4 s (or `delayMs`), and one panel that reports once, at 0 s:
 * visible until 45 s, hidden (or off, with `backgroundSeconds = 0`) from 45.001 s.
 */
function lastReportAtStart(backgroundSeconds: number, delayMs = 400) {
  const s = setup({ botCount: 50, urgent: [1, 2, 3, 4, 5], delayMs, settings: { ...DEFAULTS, backgroundSeconds } })
  const presence = createPresence(s.clock)
  presence.report('panel-a')
  s.scheduler.setPresence(presence)
  const finish = async () => {
    const stopping = s.scheduler.stop()
    await s.clock.advance(delayMs)
    await stopping
  }
  return { ...s, presence, finish }
}

const LAST_REPORT_EXPIRED = START + 45 * SECOND

for (const refreshAt of [44_800, 44_900]) {
  test(`backgroundSeconds 0: a refresh at ${refreshAt / SECOND} s still going when the last report expires starts no read after 45 s`, async () => {
    const s = lastReportAtStart(0)
    await s.clock.advance(refreshAt)
    assert.equal(s.reader.inFlight(), 0, 'the visible turn at 40 s is over')
    assert.deepEqual(s.scheduler.refreshNow(), { started: true })
    await s.clock.advance(15 * SECOND)
    await s.finish()
    assert.ok(s.reader.calls.some((c) => c.at === START + refreshAt), 'the refresh read while visible')
    assert.deepEqual(secondsOf(s.reader.calls.filter((c) => c.at > LAST_REPORT_EXPIRED)), [])
  })
}

test('backgroundSeconds 0: a turn\'s read waiting behind a refresh does not start once the last report has expired', async () => {
  // A 1-second Reader: the refresh at 35 s reads until 46 s, its last read starting at 45 s, still
  // visible. The turn due at 40 s has been waiting behind it since then.
  const s = lastReportAtStart(0, 1_000)
  await s.clock.advance(35 * SECOND)
  assert.deepEqual(s.scheduler.refreshNow(), { started: true })
  await s.clock.advance(MINUTE)
  await s.finish()
  assert.ok(s.reader.calls.some((c) => c.at === START + 45 * SECOND), 'the refresh read at 45 s, still visible')
  assert.deepEqual(secondsOf(s.reader.calls.filter((c) => c.at > LAST_REPORT_EXPIRED)), [])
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

// --- AC-3: urgent bots first and more often, the rest in turn ---------------------------------

/** Item reads per bot, and when each bot's items were first read. */
function itemReads(calls: readonly Call[]) {
  const counts = new Map<string, number>()
  const first = new Map<string, number>()
  calls.filter(isKind('bot.item.list')).forEach((c, order) => {
    const bot = botOf(c)!
    counts.set(bot, (counts.get(bot) ?? 0) + 1)
    if (!first.has(bot)) first.set(bot, order)
  })
  return { counts, first }
}

for (const botCount of [7, 50]) {
  test(`${botCount} bots: urgent bots' items are read first and more often; every bot is read within the hour`, async () => {
    const { clock, reader, scheduler, input } = setup({ botCount, urgent: [3, 5] })
    await clock.advance(HOUR)
    await scheduler.stop()
    const { counts, first } = itemReads(reader.calls.filter((c) => c.at < START + HOUR))
    const urgent = new Set(input.urgentBotIds)
    const others = input.botIds.filter((id) => !urgent.has(id))

    assert.equal(counts.size, botCount, 'every bot read at least once')
    for (const id of urgent) {
      assert.equal(counts.get(id), 180, 'an urgent bot is read every 20-second turn')
      assert.ok(first.get(id)! < 2, 'the first two item reads are the urgent bots')
    }
    for (const id of others) assert.ok(counts.get(id)! < 180, `bot ${id}: ${counts.get(id)}`)
    const firstItemAt = reader.calls.find(isKind('bot.item.list'))!.at
    assert.equal(firstItemAt, START)
  })
}

test('200 bots: the rotation reads each bot work list and chats in turn, so both are read within the hour', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 200 })
  await clock.advance(HOUR)
  await scheduler.stop()
  const hour = reader.calls.filter((c) => c.at < START + HOUR)
  assert.ok(hour.filter(isKind('bot.work.list')).length >= 60, 'work lists')
  assert.ok(hour.filter(isKind('bot.chats')).length >= 60, 'chats')
})

test('with more than two urgent bots, they take turns in two slots and the others still get one', async () => {
  const { clock, reader, scheduler, input } = setup({ botCount: 50, urgent: [1, 2, 3, 4, 5] })
  await clock.advance(HOUR)
  await scheduler.stop()
  const { counts } = itemReads(reader.calls.filter((c) => c.at < START + HOUR))
  const urgent = new Set(input.urgentBotIds)
  const urgentCounts = input.urgentBotIds.map((id) => counts.get(id)!)
  const otherCounts = input.botIds.filter((id) => !urgent.has(id)).map((id) => counts.get(id) ?? 0)
  assert.equal(counts.size, 50)
  assert.ok(Math.min(...urgentCounts) > Math.max(...otherCounts), `${urgentCounts} vs ${Math.max(...otherCounts)}`)
  // 180 turns: 2 urgent slots shared by 5 bots, 1 slot shared by 45. Only in the first turn does
  // the third slot go to an urgent bot: none has been read yet, and a tie goes to the urgent one.
  assert.deepEqual(urgentCounts, [73, 72, 72, 72, 72])
  assert.equal(otherCounts.reduce((a, b) => a + b, 0), 179)
})

for (const [botCount, urgentCount] of [[7, 2], [7, 5], [50, 5], [50, 34]] as const) {
  test(`${botCount} bots, ${urgentCount} urgent: every urgent bot is read before any other, each at least as often, and every bot within the hour`, async () => {
    const urgentNumbers = Array.from({ length: urgentCount }, (_, i) => i + 1)
    const { clock, reader, scheduler, input } = setup({ botCount, urgent: urgentNumbers, delayMs: 1 })
    await clock.advance(HOUR)
    const stopping = scheduler.stop()
    await clock.advance(1)
    await stopping
    const items = reader.calls.filter((c) => isKind('bot.item.list')(c) && c.at < START + HOUR)
    const countOf = (id: string) => items.filter((c) => botOf(c) === id).length
    const firstAt = (id: string) => items.find((c) => botOf(c) === id)?.at ?? Infinity
    const urgent = input.urgentBotIds
    const others = input.botIds.filter((id) => !urgent.includes(id))
    const summary = `urgent ${urgent.map(countOf)}, others ${others.map(countOf)}`

    assert.ok(Math.max(...urgent.map(firstAt)) < Math.min(...others.map(firstAt)), 'urgent first')
    assert.ok(Math.min(...urgent.map(countOf)) >= Math.max(...others.map(countOf)), summary)
    assert.ok(others.every((id) => countOf(id) >= 1), summary)
    assert.equal(items.length, 3 * 180, 'three item reads a turn')
  })
}

test('50 bots, none urgent: the three item slots go round all of them', async () => {
  const { clock, reader, scheduler, input } = setup({ botCount: 50 })
  await clock.advance(HOUR)
  await scheduler.stop()
  const { counts } = itemReads(reader.calls.filter((c) => c.at < START + HOUR))
  const all = input.botIds.map((id) => counts.get(id) ?? 0)
  assert.ok(all.every((n) => n === 10 || n === 11), `${all}`) // 540 reads over 50 bots
})

test('a bot that becomes urgent is read in the next turn', async () => {
  const { clock, reader, scheduler, input } = setup({ botCount: 50 })
  await clock.advance(5 * MINUTE + SECOND)
  const late = input.botIds[40]!
  input.urgentBotIds = [late]
  const before = reader.calls.length
  await clock.advance(20 * SECOND)
  await scheduler.stop()
  const next = reader.calls.slice(before).filter(isKind('bot.item.list'))
  assert.equal(botOf(next[0]!), late)
})

// --- AC-4: a failing piece of data backs off alone ---------------------------------------------

const failure: Result = { ok: false, error: { code: 'cli_error', message: 'failed' } }

/** Fails the reads `fails` picks while `failing.now` is true; every other read gets new data. */
function failingWhere(fails: (query: Query) => boolean) {
  const failing = { now: true }
  const respond: Respond = (query, n) => (failing.now && fails(query) ? failure : changingData(query, n))
  return { failing, respond }
}

const secondsOf = (calls: readonly Call[]) => calls.map((c) => (c.at - START) / SECOND)

test('a query kind that keeps failing is read 20, 40, 80, 160 s apart, then every 5 minutes; the rest as usual', async () => {
  const { respond } = failingWhere((q) => q.kind === 'orchestration.inbox')
  const { clock, reader, scheduler, input } = setup({ botCount: 7, urgent: [3], respond })
  await clock.advance(20 * MINUTE)
  await scheduler.stop()
  assert.deepEqual(secondsOf(reader.calls.filter(isKind('orchestration.inbox'))), [0, 20, 60, 140, 300, 600, 900, 1200])
  const urgentItems = reader.calls.filter((c) => isKind('bot.item.list')(c) && botOf(c) === input.urgentBotIds[0])
  assert.equal(urgentItems.length, 61, 'the urgent bot is still read every 20 s')
})

test('once the failing data reads again, it is back to every turn', async () => {
  const { failing, respond } = failingWhere((q) => q.kind === 'orchestration.inbox')
  const { clock, reader, scheduler } = setup({ botCount: 7, respond })
  await clock.advance(650 * SECOND)
  failing.now = false
  await clock.advance(350 * SECOND) // to 1000 s
  await scheduler.stop()
  assert.deepEqual(
    secondsOf(reader.calls.filter(isKind('orchestration.inbox'))),
    [0, 20, 60, 140, 300, 600, 900, 920, 940, 960, 980, 1000],
  )
})

test('a per-bot query backs off for that bot only', async () => {
  const { clock, reader, scheduler, input } = setup({
    botCount: 7,
    urgent: [3, 5],
    respond: failingWhere((q) => q.kind === 'bot.item.list' && q.bot === botId(3)).respond,
  })
  await clock.advance(10 * MINUTE)
  await scheduler.stop()
  const itemsOf = (id: string) => reader.calls.filter((c) => isKind('bot.item.list')(c) && botOf(c) === id)
  assert.deepEqual(secondsOf(itemsOf(input.urgentBotIds[0]!)), [0, 20, 60, 140, 300, 600])
  assert.equal(itemsOf(input.urgentBotIds[1]!).length, 31, 'the other urgent bot: every 20 s')
  assert.ok(
    reader.calls.some((c) => c.query.kind === 'bot.chats' && botOf(c) === botId(3)),
    'other data of the same bot is still read',
  )
})

test('a failure that comes back after the turn was planned still holds that data back', async () => {
  const { respond } = failingWhere((q) => q.kind === 'orchestration.inbox')
  const { clock, reader, scheduler } = setup({ botCount: 50, urgent: [3, 5], delayMs: 400, respond })
  // The refresh reads mail first and it fails at 0.4 s; the first turn, planned at 0 s with mail in
  // it, gets the Reader only after the refresh's twelve reads, at 4.8 s.
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(30 * SECOND)
  const stopping = scheduler.stop()
  await clock.advance(400)
  await stopping
  assert.ok(reader.calls.some((c) => c.at >= START + 4_800 && c.at < START + 20 * SECOND), 'the first turn did read')
  assert.deepEqual(secondsOf(reader.calls.filter(isKind('orchestration.inbox'))).filter((t) => t < 20.4), [0])
})

test('refreshNow skips data that is backing off, and reads the rest', async () => {
  const { respond } = failingWhere((q) => q.kind === 'orchestration.inbox')
  const { clock, reader, scheduler } = setup({ botCount: 7, respond })
  await clock.advance(61 * SECOND) // mail failed at 0, 20 and 60 s: it waits until 140 s
  const before = reader.calls.length
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(0)
  await scheduler.stop()
  const refresh = reader.calls.slice(before)
  assert.equal(refresh.filter(isKind('orchestration.inbox')).length, 0)
  assert.deepEqual(refresh.slice(0, 2).map(label), ['bot.list', 'worktree.ps'])
  assert.deepEqual(secondsOf(reader.calls.filter(isKind('orchestration.inbox'))), [0, 20, 60])
})

for (const failingCount of [1, 2]) {
  test(`50 bots, 5 urgent, ${failingCount} of them failing: the healthy urgent bots are read no less than when all are healthy`, async () => {
    /** Item reads in an hour per urgent bot, with the first `bad` urgent bots always failing. */
    const urgentHour = async (bad: number) => {
      const fails = (q: Query) => q.kind === 'bot.item.list' && bots(bad).includes(q.bot)
      const { clock, reader, scheduler, input } = setup({ botCount: 50, urgent: [1, 2, 3, 4, 5], respond: failingWhere(fails).respond })
      await clock.advance(HOUR)
      await scheduler.stop()
      const { counts } = itemReads(reader.calls.filter((c) => c.at < START + HOUR))
      return input.urgentBotIds.map((id) => counts.get(id) ?? 0)
    }
    const healthy = await urgentHour(0)
    const withFailing = await urgentHour(failingCount)
    for (let i = failingCount; i < 5; i++) {
      assert.ok(withFailing[i]! >= healthy[i]!, `all healthy ${healthy}, with ${failingCount} failing ${withFailing}`)
    }
    // the failing ones back off: 0, 20, 60, 140, 300 s, then every 5 minutes
    for (let i = 0; i < failingCount; i++) assert.ok(withFailing[i]! <= 16, `${withFailing}`)
  })
}

// --- AC-5: Presence decides the tier from the next turn ------------------------------------------

/** Runs the clock in 15-second steps, calling `each` at the start of every step. */
async function every15s(clock: FakeClock, seconds: number, each: (t: number) => void) {
  for (let t = 0; t < seconds; t += 15) {
    each(t)
    await clock.advance(15 * SECOND)
  }
}

test('a panel that stops reporting is hidden after 45 s, from the next turn on', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7 })
  const presence = createPresence(clock)
  scheduler.setPresence(presence)
  await every15s(clock, 315, (t) => {
    if (t <= 300) {
      presence.report('panel-a')
      scheduler.setPresence(presence)
    }
  })
  await clock.advance(165 * SECOND) // to 480 s, with the last report at 300 s
  await scheduler.stop()
  const visibleTurns = Array.from({ length: 18 }, (_, i) => i * 20) // 0 … 340
  assert.deepEqual(turnTimes(reader.calls), [...visibleTurns, 400, 460])
})

test('panels that keep reporting keep the visible tier, with or without input', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7 })
  const presence = createPresence(clock)
  scheduler.setPresence(presence)
  await every15s(clock, 300, () => {
    presence.report('panel-a')
    presence.report('panel-b')
    scheduler.setPresence(presence)
  })
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), Array.from({ length: 16 }, (_, i) => i * 20)) // 0 … 300
})

test('several panels each expire 45 s after their own report; a new report brings the turn forward', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7 })
  const presence = createPresence(clock)
  presence.report('panel-a') // at 0 s, then silent until 120 s
  scheduler.setPresence(presence)
  await clock.advance(30 * SECOND)
  presence.report('panel-b') // at 30 s only
  scheduler.setPresence(presence)
  await clock.advance(90 * SECOND) // to 120 s
  presence.report('panel-a')
  scheduler.setPresence(presence)
  await clock.advance(45 * SECOND) // to 165 s
  await scheduler.stop()
  // 60 s is visible thanks to panel-b alone (panel-a expired at 45 s); at 80 s both have expired,
  // so the next turn is hidden, due at 120 s, when panel-a reports again: visible from there.
  assert.deepEqual(turnTimes(reader.calls), [0, 20, 40, 60, 120, 140, 160])
})

// --- AC-7: refreshNow reads at once, as many as the bucket holds ---------------------------------

/** What a read was, in a short form: `kind` or `kind:bot number`. */
const label = (c: Call) => {
  const bot = botOf(c)
  return bot === undefined ? c.query.kind : `${c.query.kind}:${Number(bot.slice(-12))}`
}

test('refreshNow reads mail, the bot list, agent status, then urgent and other bots\' items, as many as there are tokens', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7, urgent: [3, 5] })
  await clock.advance(130 * SECOND) // turns at 0 … 120 s leave 6 tokens; 10 s refill 3.33 more
  const before = reader.calls.length
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(0)
  const refresh = reader.calls.slice(before)
  assert.deepEqual(refresh.map(label), [
    'orchestration.inbox',
    'bot.list',
    'worktree.ps',
    'bot.item.list:3',
    'bot.item.list:5',
    // the others' items, least recently read first: one a turn, 1 2 4 6 7 1 2 at 0 … 120 s
    'bot.item.list:4',
    'bot.item.list:6',
    'bot.item.list:7',
    'bot.item.list:1',
  ])
  assert.ok(refresh.every((c) => c.at === START + 130 * SECOND))
  await scheduler.stop()
})

test('refreshNow reads at most 12, and again within 30 s it reads nothing and says when to retry', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 50, urgent: [3, 5] })
  assert.deepEqual(scheduler.refreshNow(), { started: true }) // before the first turn: 12 tokens
  await clock.advance(0)
  assert.equal(reader.calls.length, 12)
  assert.deepEqual(reader.calls.slice(0, 5).map(label), [
    'orchestration.inbox',
    'bot.list',
    'worktree.ps',
    'bot.item.list:3',
    'bot.item.list:5',
  ])
  await clock.advance(20 * SECOND)
  const before = reader.calls.length
  assert.deepEqual(scheduler.refreshNow(), { started: false, retryAfterMs: 10_000 })
  await clock.advance(0)
  assert.equal(reader.calls.length, before)
  await clock.advance(10 * SECOND)
  assert.equal(scheduler.refreshNow().started, true)
  await scheduler.stop()
})

for (const botCount of [1, 7, 50, 200]) {
  test(`${botCount} bots: refreshNow every 30 s for an hour stays within the bucket: 32 in any 60 s`, async () => {
    const { clock, reader, scheduler } = setup({ botCount, urgent: botCount >= 7 ? [3, 5] : [] })
    for (let i = 0; i < 120; i++) {
      assert.equal(scheduler.refreshNow().started, true)
      await clock.advance(30 * SECOND)
    }
    await scheduler.stop()
    assert.ok(maxInAnyMinute(reader.calls) <= 32, `max in 60 s: ${maxInAnyMinute(reader.calls)}`)
    // The bucket's long-run bound: 12 gathered plus 20 a minute.
    assert.ok(reader.calls.filter((c) => c.at < START + HOUR).length <= 12 + 20 * 60)
  })
}

// The hour's limit (design 8.2): the bucket starts full, so an hour holds what it gathered plus
// sixty minutes of refill. The average per minute is read as that total over 60.
const HOUR_LIMIT = { visible: 20 * 60 + 12, hidden: 6 * 60 + 6 }
const WINDOW_LIMIT = { visible: 32, hidden: 12 }

test('visible every 15 s, 50 bots, new data every read: an hour stays within its total and any 60 s', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 50, urgent: [3, 5], settings: { ...DEFAULTS, visibleSeconds: 15 } })
  await clock.advance(HOUR)
  await scheduler.stop()
  const hour = reader.calls.filter((c) => c.at < START + HOUR).length
  assert.ok(hour <= HOUR_LIMIT.visible, `calls in the hour: ${hour}`)
  assert.ok(hour >= 15 * 60, `calls in the hour: ${hour}`)
  assert.ok(maxInAnyMinute(reader.calls) <= WINDOW_LIMIT.visible, `max in 60 s: ${maxInAnyMinute(reader.calls)}`)
})

for (const presence of ['visible', 'hidden'] as const) {
  test(`${presence}, default settings, refreshNow every 30 s: an hour stays within its total and any 60 s`, async () => {
    const { clock, reader, scheduler } = setup({ botCount: 50, urgent: [3, 5], presence })
    for (let i = 0; i < 120; i++) {
      assert.equal(scheduler.refreshNow().started, true)
      await clock.advance(30 * SECOND)
    }
    await scheduler.stop()
    const hour = reader.calls.filter((c) => c.at < START + HOUR).length
    assert.ok(hour <= HOUR_LIMIT[presence], `calls in the hour: ${hour}`)
    assert.ok(hour >= HOUR_LIMIT[presence] - 30, `calls in the hour: ${hour}`)
    assert.ok(maxInAnyMinute(reader.calls) <= WINDOW_LIMIT[presence], `max in 60 s: ${maxInAnyMinute(reader.calls)}`)
  })
}

test('hidden after the last visible turn: refreshes at 46 and 76 s take from the hidden bucket, 12 in any 60 s', async () => {
  const s = lastReportAtStart(60)
  await s.clock.advance(46 * SECOND)
  assert.equal(s.reader.inFlight(), 0, 'the visible turn at 40 s is over')
  assert.deepEqual(s.scheduler.refreshNow(), { started: true })
  await s.clock.advance(30 * SECOND)
  assert.deepEqual(s.scheduler.refreshNow(), { started: true })
  await s.clock.advance(60 * SECOND) // to 136 s
  await s.finish()
  const hidden = s.reader.calls.filter((c) => c.at > LAST_REPORT_EXPIRED)
  // The visible turns of 0, 20 and 40 s read 18 in the 60 s before 46 s: a read on a hidden token
  // waits until 11 are left, once the turn's read of 20 s is more than 60 s old.
  assert.equal(hidden[0]?.at, START + 80_001, 'the first refresh read once there was room')
  assert.ok(maxInAnyMinute(hidden) <= WINDOW_LIMIT.hidden, `max in 60 s while hidden: ${maxInAnyMinute(hidden)}`)
})

test('hidden every 600 s, refreshNow every 30 s from 120 s: that hour stays within the hidden total and any 60 s', async () => {
  const s = lastReportAtStart(600)
  await s.clock.advance(120 * SECOND)
  const from = s.clock.now()
  for (let i = 0; i < 120; i++) {
    assert.equal(s.scheduler.refreshNow().started, true)
    await s.clock.advance(30 * SECOND)
  }
  await s.finish()
  const hour = s.reader.calls.filter((c) => c.at >= from && c.at < from + HOUR).length
  assert.ok(hour <= HOUR_LIMIT.hidden, `calls in the hour: ${hour}`)
  assert.ok(hour >= HOUR_LIMIT.hidden - 30, `calls in the hour: ${hour}`)
  const hidden = s.reader.calls.filter((c) => c.at > LAST_REPORT_EXPIRED)
  assert.ok(maxInAnyMinute(hidden) <= WINDOW_LIMIT.hidden, `max in 60 s while hidden: ${maxInAnyMinute(hidden)}`)
})

/**
 * Design 8.2: the limit of any 60 s is set by the bucket each read took its token from. 7 bots, 2
 * urgent, visible every 120 s, hidden every 60 s. The first turn starts hidden at 0 s; its inbox
 * takes 0.5 s. At 0.1 s a panel reports, once, and a refresh starts: the bucket turns visible, and
 * the refresh's last read takes 7 s, so the turn's remaining reads come at 7.5 to 15 s on visible
 * tokens. The panel's report expires at 45.1 s, and a refresh at 45.101 s turns the bucket hidden.
 * On the bucket alone, the 60 s from the first of those visible reads held 13 reads: within 32, as
 * five took a visible token. A read on a hidden token now also waits until fewer than 12 reads
 * started in the 60 s before it, so the hidden reads after 45.101 s wait for room and that window
 * holds 12. Every window of hidden tokens only, for the hour, holds 12 at most.
 */
test('hidden turn, visible refresh, hidden refresh: any 60 s with a visible token holds 32, of hidden tokens only 12, for an hour', async () => {
  const clock = createFakeClock()
  const presence = createPresence(clock)
  const tiers = tokenTiers(clock, presence)
  const ids = bots(7)
  const input: PlanInput = { botIds: ids, urgentBotIds: ids.slice(0, 2), chatCountChanged: [] }
  let calls = 0
  const reader = {
    async read(): Promise<Result> {
      tiers.read()
      const n = ++calls
      await new Promise<void>((resolve) => clock.setTimeout(resolve, n === 1 ? 500 : n === 6 ? 7_000 : 1))
      return { ok: true, data: { n } }
    },
  }
  const planInput = () => {
    tiers.batchStarted()
    return input
  }
  const scheduler = createScheduler({ clock, reader, planInput })
  scheduler.setPresence(presence)
  scheduler.setSettings({ visibleSeconds: 120, backgroundSeconds: 60, demoData: false })
  await clock.advance(100)
  presence.report('panel-a')
  scheduler.setPresence(presence)
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(45_001) // to 45.101 s
  assert.equal(presence.state(), 'hidden')
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await clock.advance(HOUR - 45_101)
  const stopping = scheduler.stop()
  await clock.advance(7 * SECOND)
  await stopping

  const at = (r: TokenRead) => `${(r.at - START) / SECOND} ${r.tier}`
  assert.deepEqual(tiers.batches.slice(0, 4).map(at), ['0 hidden', '0.1 visible', '45.101 hidden', '60 hidden'])
  // The turn of 0 s: its inbox on a hidden token, its other five on visible ones after the refresh.
  const turnAfterRefresh = tiers.reads.filter((r) => r.at >= START + 7 * SECOND && r.at < START + 45 * SECOND)
  assert.deepEqual(turnAfterRefresh.map(at), ['7.504 visible', '7.505 visible', '9.07 visible', '12.07 visible', '15.07 visible'])
  // From the first of them, 60 s hold five reads on visible tokens, so their limit is 32.
  const from = turnAfterRefresh[0]!.at
  const window = tiers.reads.filter((r) => r.at >= from && r.at <= from + MINUTE)
  assert.equal(window.filter((r) => r.tier === 'visible').length, 5)
  assert.equal(window.length, 12)
  // The hidden refresh reads one at 45.101 s, the eleventh read in 60 s; its next read waits until
  // the inbox of 0 s is more than 60 s old.
  const hiddenRefresh = tiers.reads.filter((r) => r.at >= START + 45 * SECOND && r.at < START + 60_500)
  assert.deepEqual(hiddenRefresh.map(at), ['45.101 hidden', '60.001 hidden'])
  const most = mostInAnyMinute(tiers.reads)
  assert.ok(most.any <= WINDOW_LIMIT.visible, `most in 60 s: ${most.any}`)
  assert.ok(most.hiddenOnly <= WINDOW_LIMIT.hidden, `most in 60 s of hidden tokens only: ${most.hiddenOnly}`)
  assert.ok(most.hiddenOnly >= 6, `most in 60 s of hidden tokens only: ${most.hiddenOnly}`)
  const hour = tiers.reads.filter((r) => r.at < START + HOUR)
  assert.ok(hour.length >= 6 * 59, `reads in the hour: ${hour.length}`)
})

/**
 * A refresh that takes no token can still turn the bucket visible (design 8.2), and a later batch
 * turns it hidden again with the visible refill kept. 7 bots, 2 urgent, visible every 120 s, hidden
 * every 60 s. A panel reports at 0 s; a refresh at 30 s reads until 61 s, its reads 3.1 s each. At
 * 60 s the report has expired and an event comes: the hidden turn of 60 s waits for the refresh,
 * then reads on hidden tokens. At 62 s the panel reports and a refresh starts: the bucket turns
 * visible. At 107.001 s the report has expired and a hidden refresh reads what the bucket holds; the
 * turn of 120 s reads on. On the bucket alone the turn of 60 s read six at once, the refresh of 62 s
 * found no whole token and read nothing, and the bucket, refilled at the visible rate, let 13 reads
 * on hidden tokens into 59 s, from 61 s. Now each read on a hidden token waits until fewer than 12
 * reads started in the 60 s before it.
 */
test('a refresh that reads nothing while visible, between hidden reads: any 60 s of hidden tokens only holds 12', async () => {
  const clock = createFakeClock()
  const presence = createPresence(clock)
  const tiers = tokenTiers(clock, presence)
  const ids = bots(7)
  const input: PlanInput = { botIds: ids, urgentBotIds: ids.slice(0, 2), chatCountChanged: [] }
  let calls = 0
  const reader = {
    async read(): Promise<Result> {
      tiers.read()
      const at = clock.now() - START
      await new Promise<void>((resolve) => clock.setTimeout(resolve, at >= 30_000 && at < 60_000 ? 3_100 : 50))
      return { ok: true, data: { n: ++calls } }
    },
  }
  const planInput = () => {
    tiers.batchStarted()
    return input
  }
  const scheduler = createScheduler({ clock, reader, planInput })
  const goTo = (ms: number) => clock.advance(START + ms - clock.now())
  presence.report('panel-a')
  scheduler.setPresence(presence)
  scheduler.setSettings({ visibleSeconds: 120, backgroundSeconds: 60, demoData: false })
  await goTo(30 * SECOND)
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await goTo(60 * SECOND)
  assert.equal(presence.state(), 'hidden')
  scheduler.setPresence(presence)
  scheduler.notifyEvent('workspace.created')
  await goTo(62 * SECOND)
  presence.report('panel-a')
  scheduler.setPresence(presence)
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await goTo(107_001)
  assert.equal(presence.state(), 'hidden')
  assert.deepEqual(scheduler.refreshNow(), { started: true })
  await goTo(HOUR)
  const stopping = scheduler.stop()
  await clock.advance(3_100)
  await stopping

  const at = (r: TokenRead) => `${(r.at - START) / SECOND} ${r.tier}`
  const from60 = tiers.batches.filter((b) => b.at >= START + 60 * SECOND && b.at <= START + 120 * SECOND)
  assert.deepEqual(from60.map(at), ['60 hidden', '62 visible', '107.001 hidden', '120 hidden'])
  const between = tiers.reads.filter((r) => r.at >= START + 61 * SECOND && r.at < START + 121 * SECOND)
  assert.ok(between.some((r) => r.tier === 'hidden' && r.at >= START + 107_001), 'the hidden refresh read')
  const most = mostInAnyMinute(tiers.reads)
  assert.ok(most.hiddenOnly <= WINDOW_LIMIT.hidden, `most in 60 s of hidden tokens only: ${most.hiddenOnly}`)
  assert.ok(most.any <= WINDOW_LIMIT.visible, `most in 60 s: ${most.any}`)
})

/** mulberry32: a small seeded generator, so a failing hour can be run again. */
function seeded(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const between = (min: number, max: number) => min + Math.floor(next() * (max - min + 1))
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!
  return { next, between, pick }
}

/**
 * An hour with everything at random times: reports (in spells of a panel shown and not), reads of
 * presence after a report expired, refreshes, events and settings, and a Reader taking 1 ms to 9 s.
 * With `panel: false` no panel ever reports, so every token is hidden.
 */
async function randomHour(seed: number, panel: boolean) {
  const random = seeded(seed)
  const clock = createFakeClock()
  const presence = createPresence(clock)
  const tiers = tokenTiers(clock, presence)
  const ids = bots(random.pick([1, 7, 50]))
  const input: PlanInput = { botIds: ids, urgentBotIds: ids.slice(0, 2), chatCountChanged: [] }
  let inFlight = 0
  let maxInFlight = 0
  const reader = {
    async read(): Promise<Result> {
      tiers.read()
      maxInFlight = Math.max(maxInFlight, ++inFlight)
      const roll = random.next()
      const delay = roll < 0.5 ? random.between(1, 500) : roll < 0.85 ? random.between(500, 3_500) : random.between(3_500, 9_000)
      await new Promise<void>((resolve) => clock.setTimeout(resolve, delay))
      inFlight--
      return { ok: true, data: { n: random.next() } }
    },
  }
  const planInput = () => {
    tiers.batchStarted()
    return input
  }
  const scheduler = createScheduler({ clock, reader, planInput })
  scheduler.setPresence(presence)
  const randomSettings = (): SchedulerSettings => ({
    visibleSeconds: random.pick([15, 20, 45, 90, 120, 120]),
    backgroundSeconds: random.pick([0, 30, 60, 60, 90, 600]),
    demoData: random.next() < 0.1,
  })
  scheduler.setSettings({ ...randomSettings(), demoData: false })
  let shown = panel && random.next() < 0.5
  let spellEnds = 0
  while (clock.now() < START + HOUR) {
    await clock.advance(random.between(200, 15_000))
    if (clock.now() >= spellEnds) {
      shown = panel && random.next() < 0.5
      spellEnds = clock.now() + random.between(MINUTE, 6 * MINUTE)
    }
    const roll = random.next()
    if (roll < 0.35) {
      // While no panel is shown, now and then one is drawn once and the user refreshes.
      const blip = !shown && panel && random.next() < 0.2
      if (shown || blip) presence.report('panel-a')
      scheduler.setPresence(presence)
      if (blip) scheduler.refreshNow()
    } else if (roll < 0.5) scheduler.setPresence(presence)
    else if (roll < 0.7) scheduler.refreshNow()
    else if (roll < 0.85) scheduler.notifyEvent(random.pick(['agent.status.changed', 'workspace.created', 'workspace.removed']))
    else if (roll < 0.9) scheduler.setSettings(randomSettings())
  }
  const stopping = scheduler.stop()
  await clock.advance(10 * SECOND)
  await stopping
  return { reads: tiers.reads, maxInFlight }
}

// 442, 525, 797, 1559 and 1925 are hours in which the bucket alone let 13 or 14 hidden tokens into 60 s.
for (const seed of [1, 2, 3, 442, 525, 797, 1559, 1925]) {
  test(`a random hour (seed ${seed}): any 60 s holds 32, of hidden tokens only 12, and the hour its total`, async () => {
    const { reads, maxInFlight } = await randomHour(seed, true)
    assert.equal(maxInFlight, 1)
    const most = mostInAnyMinute(reads)
    assert.ok(most.hiddenOnly <= WINDOW_LIMIT.hidden, `most in 60 s of hidden tokens only: ${most.hiddenOnly}`)
    assert.ok(most.any <= WINDOW_LIMIT.visible, `most in 60 s: ${most.any}`)
    const hour = reads.filter((r) => r.at < START + HOUR).length
    assert.ok(hour <= HOUR_LIMIT.visible, `reads in the hour: ${hour}`)
    assert.ok(reads.some((r) => r.tier === 'visible') && reads.some((r) => r.tier === 'hidden'), 'both tiers read')
  })
}

for (const seed of [11, 12, 13, 14]) {
  test(`a random hour with no panel (seed ${seed}): any 60 s holds 12, and the hour the hidden total`, async () => {
    const { reads, maxInFlight } = await randomHour(seed, false)
    assert.equal(maxInFlight, 1)
    assert.ok(reads.every((r) => r.tier === 'hidden'))
    const most = mostInAnyMinute(reads)
    assert.ok(most.hiddenOnly <= WINDOW_LIMIT.hidden, `most in 60 s of hidden tokens only: ${most.hiddenOnly}`)
    const hour = reads.filter((r) => r.at < START + HOUR).length
    assert.ok(hour <= HOUR_LIMIT.hidden, `reads in the hour: ${hour}`)
    assert.ok(hour >= 60, `reads in the hour: ${hour}`)
  })
}

test('hidden: refreshNow takes from the hidden bucket, 6 at most', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 50, presence: 'hidden' })
  assert.equal(scheduler.refreshNow().started, true)
  await clock.advance(0)
  await scheduler.stop()
  assert.equal(reader.calls.length, 6)
})

// --- Events, changed chat counts, and stretching the interval when idle (design 8.3) -----------

/** The reads of the turn that started at `seconds`. */
const turnAt = (calls: readonly Call[], seconds: number) =>
  calls.filter((c) => c.at === START + seconds * SECOND).map(label)

test('events put worktree ps first in the next turn\'s wide slots, once however many came', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7 })
  await clock.advance(25 * SECOND)
  scheduler.notifyEvent('agent.status.changed')
  scheduler.notifyEvent('workspace.created')
  scheduler.notifyEvent('workspace.removed')
  await clock.advance(85 * SECOND) // to 110 s
  await scheduler.stop()
  const turn = turnAt(reader.calls, 40)
  assert.equal(turn.length, 6)
  assert.equal(turn[4], 'worktree.ps', 'first of the wide slots, after mail and three items')
  // read at 0 as a 60-second read, at 40 for the events, and 60 s after that
  assert.deepEqual(secondsOf(reader.calls.filter(isKind('worktree.ps'))), [0, 40, 100])
})

test('with a reader taking 0.4 s, the bot list, agent status and workers are each read every 60 s, not 80', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7, urgent: [1, 2], delayMs: 400 })
  await clock.advance(10 * MINUTE)
  const stopping = scheduler.stop()
  await clock.advance(400)
  await stopping
  for (const kind of ['bot.list', 'worktree.ps', 'orchestration.workerList'] as const) {
    const times = secondsOf(reader.calls.filter(isKind(kind)))
    const gaps = times.slice(1).map((t, i) => t - times[i]!)
    assert.ok(gaps.length >= 9, `${kind}: ${times}`)
    // Within one turn a read can move by a few 0.4-second reads; a skipped turn would be 20 s more.
    for (const gap of gaps) assert.ok(Math.abs(gap - 60) <= 6 * 0.4, `${kind}: ${times}`)
  }
})

test('bots whose chat count changed have their chats read first in the wide slots', async () => {
  const { clock, reader, scheduler, input } = setup({ botCount: 7 })
  await clock.advance(25 * SECOND)
  input.chatCountChanged = [botId(6)]
  await clock.advance(20 * SECOND)
  await scheduler.stop()
  // At 40 s no 60-second read is due; the rotation alone would read bot 1's work next.
  assert.deepEqual(turnAt(reader.calls, 40).slice(4), ['bot.chats:6', 'bot.work.list:1'])
})

// The first turn has nothing to compare with; turns at 20 … 120 s are the first six with the same
// results, so the interval is 30 s from there, 45 s after six more, then 60 s.
const IDLE_TURNS = [0, 20, 40, 60, 80, 100, 120, 150, 180, 210, 240, 270, 300, 345, 390, 435, 480, 525, 570, 630]

test('six turns in a row with the same results stretch the visible interval by 1.5, up to 60 s', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7, respond: steadyData })
  await clock.advance(700 * SECOND)
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), [...IDLE_TURNS, 690])
})

test('the same result with its keys in another order counts as the same', async () => {
  const respond: Respond = (_query, n) =>
    n % 2 === 0
      ? { ok: true, data: { items: [{ id: 1, state: 'open' }], more: false } }
      : { ok: true, data: { more: false, items: [{ state: 'open', id: 1 }] } }
  const { clock, reader, scheduler } = setup({ botCount: 7, respond })
  await clock.advance(700 * SECOND)
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), [...IDLE_TURNS, 690])
})

test('the hidden interval is not stretched', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7, presence: 'hidden', respond: steadyData })
  await clock.advance(15 * MINUTE)
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), Array.from({ length: 16 }, (_, i) => i * 60))
})

for (const botCount of [1, 7]) {
  test(`hidden, ${botCount} bots: the rotation (automations, bot work, bot chats) is not read`, async () => {
    const { clock, reader, scheduler, input } = setup({ botCount, presence: 'hidden' })
    input.chatCountChanged = [input.botIds[0]!]
    await clock.advance(10 * MINUTE)
    await scheduler.stop()
    for (const kind of ['automations.list', 'bot.work.list', 'bot.chats'] as const) {
      assert.equal(reader.calls.filter(isKind(kind)).length, 0, kind)
    }
    assert.ok(reader.calls.filter(isKind('orchestration.inbox')).length >= 10, 'hidden turns do read')
  })
}

test('changed content brings the interval back from the turn that read it', async () => {
  const version = { now: 1 }
  const respond: Respond = () => ({ ok: true, data: { version: version.now } })
  const { clock, reader, scheduler } = setup({ botCount: 7, respond })
  await clock.advance(615 * SECOND)
  version.now = 2
  await clock.advance(85 * SECOND) // to 700 s
  await scheduler.stop()
  assert.deepEqual(turnTimes(reader.calls), [...IDLE_TURNS, 650, 670, 690])
})

const nudges: [string, (s: ReturnType<typeof setup>) => void][] = [
  ['an event', (s) => s.scheduler.notifyEvent('workspace.created')],
  ['refreshNow', (s) => assert.equal(s.scheduler.refreshNow().started, true)],
  [
    'presence becoming visible',
    (s) => {
      s.presence.value = 'hidden'
      s.scheduler.setPresence(s.presence)
      s.presence.value = 'visible'
      s.scheduler.setPresence(s.presence)
    },
  ],
]

for (const [name, nudge] of nudges) {
  test(`${name} brings a stretched interval back at once`, async () => {
    const s = setup({ botCount: 7, respond: steadyData })
    await s.clock.advance(575 * SECOND) // the interval is 60 s since the turn at 570 s
    nudge(s)
    await s.clock.advance(40 * SECOND) // to 615 s
    await s.scheduler.stop()
    assert.deepEqual(turnTimes(s.reader.calls).filter((t) => t > 575), [590, 610])
  })
}

// --- AC-6: never more than one read at a time; stop; onRaw --------------------------------------

for (const delayMs of [2_500, 30_000]) {
  test(`a reader taking ${delayMs / SECOND} s, with refreshNow and events on top, never has two reads running`, async () => {
    const { clock, reader, scheduler, presence } = setup({ botCount: 50, urgent: [3, 5], delayMs })
    for (let s = 0; s < 3_600; s += 7) {
      if (s % 21 === 0) scheduler.notifyEvent('agent.status.changed')
      if (s % 35 === 0) scheduler.refreshNow()
      if (s % 301 === 0) {
        presence.value = presence.value === 'visible' ? 'hidden' : 'visible'
        scheduler.setPresence(presence)
      }
      await clock.advance(7 * SECOND)
    }
    // stop waits for the read in progress, which answers only as the clock moves on
    const stopping = scheduler.stop()
    await clock.advance(delayMs)
    await stopping
    assert.equal(reader.maxInFlight(), 1)
    assert.ok(reader.calls.length >= 3_600 / (delayMs / SECOND) / 2, `calls: ${reader.calls.length}`)
    assert.ok(maxInAnyMinute(reader.calls) <= 32)
  })
}

test('stop waits for the read in progress, then reads nothing more and leaves no timer', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7, delayMs: 5_000 })
  await clock.advance(SECOND)
  assert.equal(reader.inFlight(), 1)
  let stopped = false
  void scheduler.stop().then(() => {
    stopped = true
  })
  await clock.advance(SECOND)
  assert.equal(stopped, false, 'the read started at 0 s answers at 5 s')
  await clock.advance(3 * SECOND)
  assert.equal(stopped, true)
  scheduler.notifyEvent('workspace.created')
  assert.equal(scheduler.refreshNow().started, false)
  await clock.advance(HOUR)
  assert.equal(reader.calls.length, 1)
  assert.equal(clock.pending(), 0)
})

test('onRaw gets every read: its query, the Reader\'s result as is, and when it came back', async () => {
  const { clock, reader, scheduler } = setup({ botCount: 7, delayMs: 400 })
  const raw: RawRead[] = []
  const results: Result[] = []
  const original = reader.read
  reader.read = async (query) => {
    const result = await original(query)
    results.push(result)
    return result
  }
  scheduler.onRaw((read) => raw.push(read))
  await clock.advance(MINUTE)
  const stopping = scheduler.stop()
  await clock.advance(400)
  await stopping
  assert.equal(raw.length, reader.calls.length)
  raw.forEach((read, i) => {
    assert.equal(read.query, reader.calls[i]!.query)
    assert.equal(read.result, results[i])
    assert.equal(read.at, reader.calls[i]!.at + 400)
  })
})
