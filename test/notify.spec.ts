import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { build } from '../src/model/snapshot.ts'
import { createNotifier } from '../src/notify.ts'
import type { Snapshot } from '../src/protocol.ts'
import { DEFAULT_SETTINGS, parseSettings, type WorkerSettings } from '../src/settings.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { createFakeClock, MINUTE } from './schedule-fakes.ts'
import { loadRaw } from './snapshot-fixtures.ts'
import { createFakeOrca } from './worker-fakes.ts'

afterEach(() => setLanguage('ko'))

const { raw: hubRaw, baseTime: T0 } = loadRaw('hub')

/** The hub demo `later` ms after T0, when its four decisions are 45, 15, 10 and 5 minutes old. */
const hub = (later = 0, staleNeedsYouMinutes = 30): Snapshot =>
  build(hubRaw, null, T0 + later, null, undefined, undefined, { staleNeedsYouMinutes })

const settingsOf = (patch: Partial<WorkerSettings> = {}): WorkerSettings => ({ ...DEFAULT_SETTINGS, notifyStaleDecisions: true, ...patch })

function start(stored?: unknown) {
  const clock = createFakeClock(T0)
  const host = createFakeOrca()
  if (stored !== undefined) host.storage.set('notify.v1', stored)
  const reads: string[] = []
  const state = { stopping: false }
  const get = host.orca.storage.get
  host.orca.storage.get = async (key) => {
    reads.push(key)
    return await get(key)
  }
  const { storage, log } = host.orca
  const notifier = createNotifier({
    host: host.orca.host as never,
    storage: { get: (key) => storage.get(key), set: (key, value) => storage.set(key, value) },
    clock,
    log,
    stopping: () => state.stopping,
  })
  const shown = () => host.callsOf('notifications.show').map((c) => c.params as { title: string; body: string })
  return { clock, host, reads, state, notifier, shown }
}

test('#20 AC-1: notifyStaleDecisions is off unless the setting is exactly true', () => {
  assert.equal(DEFAULT_SETTINGS.notifyStaleDecisions, false)
  const parsed = [undefined, null, 'true', 1, false, true].map((value) => parseSettings({ notifyStaleDecisions: value }).notifyStaleDecisions)
  assert.deepEqual(parsed, [false, false, false, false, false, true])
})

const ONE_OF_HUB = { title: '봇 보드', body: 'hub의 결정이 30분 넘게 기다리고 있습니다' }

test('#20 AC-2: a decision is told once it has waited longer than the threshold, not before', async () => {
  const n = start()
  const before = hub(-15 * MINUTE)
  assert.equal(before.score.needsYou, 4, 'decisions wait')
  await n.notifier.check(before, settingsOf())
  assert.deepEqual(n.shown(), [], 'exactly 30 minutes is not longer')
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual(n.shown(), [ONE_OF_HUB])
})

test('#20 AC-1: turned off, or with demo data, nothing is told and the storage is not read', async () => {
  for (const patch of [{ notifyStaleDecisions: false }, { demoData: true }]) {
    const n = start()
    await n.notifier.check(hub(), settingsOf(patch))
    assert.deepEqual([n.shown(), n.reads], [[], []])
    await n.notifier.check(hub(), settingsOf())
    assert.deepEqual(n.shown(), [ONE_OF_HUB], 'told once it is on')
  }
})

test('#20: a host that does not offer notifications is not asked', async () => {
  const n = start()
  n.host.notOffered.add('notifications.show')
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual(n.shown(), [])
})

test('#20 AC-2: decisions that are stale together are told of once, with each bot named once', async () => {
  const n = start()
  await n.notifier.check(hub(0, 14), settingsOf({ staleNeedsYouMinutes: 14 }))
  assert.deepEqual(n.shown(), [{ title: '봇 보드', body: '결정 2건이 14분 넘게 기다리고 있습니다 (hub, bot-a)' }])

  const sameBot = hub(0, 14)
  sameBot.items = sameBot.items.map((i) => ({ ...i, botId: sameBot.bots[0]!.id }))
  const m = start()
  await m.notifier.check(sameBot, settingsOf())
  assert.equal(m.shown()[0]!.body, '결정 2건이 14분 넘게 기다리고 있습니다 (hub)', 'the minutes it was judged by')
})

test('#20 AC-2: three bots are named, the others counted; English follows the language setting', async () => {
  const all = async (minutes: number) => {
    const n = start()
    await n.notifier.check(hub(5 * MINUTE, minutes), settingsOf())
    return n.shown()
  }
  assert.equal((await all(14))[0]!.body, '결정 3건이 14분 넘게 기다리고 있습니다 (hub, bot-a, bot-b)')
  assert.equal((await all(5))[0]!.body, '결정 4건이 5분 넘게 기다리고 있습니다 (hub, bot-a, bot-b 외 1개)')
  setLanguage('en')
  assert.deepEqual(await all(5), [{ title: 'Bot Board', body: '4 decisions waiting over 5m (hub, bot-a, bot-b +1)' }])
  assert.deepEqual(await all(45), [{ title: 'Bot Board', body: 'hub has a decision waiting over 45m' }])
})

test('#20 AC-4: a notification holds no word of an item, its question or its chat, whatever the bots are called', async () => {
  for (const language of ['ko', 'en'] as const) {
    setLanguage(language)
    for (const minutes of [30, 5]) {
      const snapshot = hub(5 * MINUTE, minutes)
      snapshot.items = snapshot.items.map((i) => ({
        ...i,
        title: 'SECRET title',
        chat: { ...i.chat, title: 'SECRET chat' },
        question: i.question && {
          ...i.question,
          text: 'SECRET text',
          gist: 'SECRET gist',
          decisions: [{ question: 'SECRET choice', replies: [{ label: 'SECRET label', recommended: true }], multi: false }],
        },
        wait: { text: 'SECRET wait', at: T0 },
      }))
      snapshot.bots = snapshot.bots.map((b) => ({ ...b, name: `{count} $& ${b.name}`, specialty: 'SECRET specialty', lastSaid: 'SECRET said' }))
      const n = start()
      await n.notifier.check(snapshot, settingsOf())
      const { title, body } = n.shown()[0]!
      assert.ok(!`${title}${body}`.includes('SECRET'), body)
      assert.ok(body.includes('{count} $& hub'), 'the name as it is')
      assert.deepEqual(Object.keys(n.shown()[0]!), ['title', 'body'])
    }
  }
})

test('#20 AC-4: a bot that is not on the board is unknown, named once', async () => {
  const snapshot = hub(0, 14)
  snapshot.bots = []
  const n = start()
  await n.notifier.check(snapshot, settingsOf())
  assert.equal(n.shown()[0]!.body, '결정 2건이 14분 넘게 기다리고 있습니다 (알 수 없는 봇)')
  snapshot.signals = snapshot.signals.filter((s) => s.kind !== 'stale-needs-you' || s.itemUid === snapshot.items[0]!.uid)
  const m = start()
  await m.notifier.check(snapshot, settingsOf())
  assert.equal(m.shown()[0]!.body, '알 수 없는 봇의 결정이 14분 넘게 기다리고 있습니다')
})

const keysOf = (n: ReturnType<typeof start>) => Object.keys((n.host.storage.get('notify.v1') as { sent: Record<string, number> }).sent)
const [first, second] = hub().items
const staleOnly = (snapshot: Snapshot, ...uids: string[]): Snapshot => ({
  ...snapshot,
  signals: snapshot.signals.filter((s) => s.kind === 'stale-needs-you' && uids.includes(s.itemUid!)),
})
const asking = (snapshot: Snapshot, uid: string, eventId: string | null): Snapshot => ({
  ...snapshot,
  items: snapshot.items.map((i) => (i.uid === uid ? { ...i, question: eventId === null ? null : { ...first!.question!, eventId } } : i)),
})
const LATER = 60 * MINUTE

test('#20 AC-3: a question is told of once, in one session and after a restart', async () => {
  const n = start()
  await n.notifier.check(hub(), settingsOf())
  await n.clock.advance(LATER)
  await n.notifier.check(hub(), settingsOf())
  assert.equal(n.shown().length, 1)
  assert.deepEqual(n.host.storage.get('notify.v1'), { schema: 1, sent: { [`${first!.uid}:${first!.question!.eventId}`]: T0 } })

  const again = start(n.host.storage.get('notify.v1'))
  await again.clock.advance(LATER)
  await again.notifier.check(hub(), settingsOf())
  assert.deepEqual(again.shown(), [])
})

test('#20 AC-3: a new question of the same item is told of again, and so is one that has no question yet', async () => {
  const n = start()
  for (const eventId of [null, 'ev_new', null, 'ev_newer', 'ev_new']) {
    await n.notifier.check(asking(hub(), first!.uid, eventId), settingsOf())
    await n.clock.advance(LATER)
  }
  assert.equal(n.shown().length, 3)
  assert.deepEqual(keysOf(n), [`${first!.uid}:no-question`, `${first!.uid}:ev_new`, `${first!.uid}:ev_newer`])
})

test('#20 AC-3: only what was not told yet is counted', async () => {
  const n = start()
  await n.notifier.check(hub(), settingsOf())
  await n.clock.advance(LATER)
  await n.notifier.check(hub(0, 14), settingsOf())
  assert.equal(n.shown()[1]!.body, 'bot-a의 결정이 14분 넘게 기다리고 있습니다')
})

const uids = hub().items.filter((i) => i.status === 'needs_you').map((i) => i.uid)

test('#20 AC-2: notifications are ten minutes apart; what turned stale meanwhile is told of together', async () => {
  const n = start()
  const all = hub(5 * MINUTE, 5)
  const check = (count: number) => n.notifier.check(staleOnly(all, ...uids.slice(0, count)), settingsOf())
  await check(1)
  await n.clock.advance(MINUTE)
  await check(2)
  await n.clock.advance(9 * MINUTE - 1)
  await check(3)
  assert.equal(n.shown().length, 1)
  assert.equal(keysOf(n).length, 1, 'what is held back is not told')
  await n.clock.advance(1)
  await check(3)
  assert.deepEqual(n.shown().slice(1).map((s) => s.body), ['결정 2건이 5분 넘게 기다리고 있습니다 (bot-a, bot-b)'])
  await n.clock.advance(10 * MINUTE - 1)
  await check(4)
  assert.equal(n.shown().length, 2, 'ten minutes from the last one')
})

test('#20 AC-2: a decision answered while it is held back is not told of', async () => {
  const n = start()
  const all = hub(5 * MINUTE, 5)
  await n.notifier.check(staleOnly(all, uids[0]!), settingsOf())
  await n.notifier.check(staleOnly(all, uids[0]!, uids[1]!), settingsOf())
  await n.clock.advance(10 * MINUTE)
  await n.notifier.check(staleOnly(all, uids[0]!), settingsOf())
  assert.equal(n.shown().length, 1)
})

test('#20 AC-2: the ten minutes go on over a restart, from the latest time that is not in the future', async () => {
  const n = start({ schema: 1, sent: { 'a:1': T0 - 20 * MINUTE, 'a:2': T0 - MINUTE, 'a:3': T0 + LATER } })
  await n.notifier.check(hub(), settingsOf())
  await n.clock.advance(9 * MINUTE - 1)
  await n.notifier.check(hub(), settingsOf())
  assert.equal(n.shown().length, 0)
  await n.clock.advance(1)
  await n.notifier.check(hub(), settingsOf())
  assert.equal(n.shown().length, 1)
})

function manyStale(count: number): Snapshot {
  const base = hub()
  const signal = base.signals.find((s) => s.kind === 'stale-needs-you')!
  const ids = Array.from({ length: count }, (_, i) => `item-${String(i).padStart(4, '0')}`)
  return {
    ...base,
    items: ids.map((uid) => ({ ...first!, uid })),
    signals: ids.map((itemUid) => ({ ...signal, itemUid })),
  }
}

test('#20 AC-3: notify.v1 keeps 500 keys: the oldest go first, of the same time the first by key', async () => {
  const stored = Object.fromEntries(Array.from({ length: 499 }, (_, i) => [`old-${String(i).padStart(3, '0')}`, T0 - LATER]))
  const n = start({ schema: 1, sent: { ...stored, newest: T0 - LATER + 1 } })
  await n.notifier.check(hub(), settingsOf())
  const kept = keysOf(n)
  assert.equal(kept.length, 500)
  assert.deepEqual([kept.includes('old-000'), kept.includes('old-001'), kept.includes('newest')], [false, true, true])
  assert.ok(kept.includes(`${first!.uid}:${first!.question!.eventId}`))

  const m = start()
  await m.notifier.check(manyStale(503), settingsOf())
  const keys = keysOf(m).sort()
  assert.deepEqual([keys.length, keys[0]!.split(':')[0]], [500, 'item-0003'])
  assert.ok(m.shown()[0]!.body.startsWith('결정 503건'))
})

test('#20 AC-3: more than 500 stale decisions at once are told of once each while the worker runs', async () => {
  const n = start()
  await n.notifier.check(manyStale(503), settingsOf())
  await n.clock.advance(LATER)
  await n.notifier.check(manyStale(503), settingsOf())
  assert.equal(n.shown().length, 1)

  const again = start(n.host.storage.get('notify.v1'))
  await again.clock.advance(LATER)
  await again.notifier.check(manyStale(503), settingsOf())
  assert.ok(again.shown()[0]!.body.startsWith('결정 3건'), 'the three that were not kept')
})

test('#20 AC-3: a stored value that is not one of ours is started over from empty', async () => {
  const key = `${first!.uid}:${first!.question!.eventId}`
  const broken: unknown[] = [
    null, 'x', 7, [], {}, { schema: 1 }, { schema: 1, sent: null }, { schema: 1, sent: [T0] }, { schema: '1', sent: { [key]: T0 - LATER } },
    { schema: 0, sent: { [key]: T0 - LATER } }, { sent: { [key]: T0 - LATER } }, { schema: 1, sent: { [key]: '1' } },
    { schema: 1, sent: { [key]: T0 - LATER, other: null } },
  ]
  for (const value of broken) {
    const n = start(value)
    await n.notifier.check(hub(), settingsOf())
    assert.equal(n.shown().length, 1, JSON.stringify(value))
    assert.deepEqual(n.host.storage.get('notify.v1'), { schema: 1, sent: { [key]: T0 } }, JSON.stringify(value))
  }
})

test('#20 AC-3: a value of a newer schema stays as it is; the session keeps its own', async () => {
  const newer = { schema: 2, sent: { something: 'else' } }
  const n = start(newer)
  await n.notifier.check(hub(), settingsOf())
  await n.clock.advance(LATER)
  await n.notifier.check(hub(), settingsOf())
  assert.equal(n.shown().length, 1)
  assert.deepEqual(n.host.storage.get('notify.v1'), newer)
})

const offline = async (): Promise<never> => {
  throw new Error('offline at /demo/hub')
}

test('#20: a notification that fails or is not delivered is not counted as told', async () => {
  for (const fail of [offline, async () => ({ delivered: false })]) {
    const n = start()
    const call = n.host.orca.host.call
    n.host.orca.host.call = fail as never
    await n.notifier.check(hub(), settingsOf())
    assert.equal(n.host.storage.has('notify.v1'), false)
    assert.equal(n.host.logs.length, 1)
    assert.ok(!n.host.logs[0]!.includes('offline'), 'the failure text stays out of the log')
    n.host.orca.host.call = call
    await n.notifier.check(hub(), settingsOf())
    assert.deepEqual([n.shown(), keysOf(n).length], [[ONE_OF_HUB], 1])
  }
})

test('#20: a storage that cannot be read does not stop notifications, and what it holds is not lost', async () => {
  const old = `${second!.uid}:${second!.question!.eventId}`
  const n = start({ schema: 1, sent: { [old]: T0 - LATER } })
  const get = n.host.orca.storage.get
  n.host.orca.storage.get = offline
  await n.notifier.check(hub(), settingsOf())
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual(n.shown(), [ONE_OF_HUB])
  assert.ok(n.host.logs.length > 0 && n.host.logs.every((l) => !l.includes('offline')))

  n.host.orca.storage.get = get
  await n.clock.advance(LATER)
  await n.notifier.check(hub(0, 14), settingsOf())
  assert.equal(n.shown().length, 1, 'the one stored is not told of again')
  assert.deepEqual(keysOf(n), [old, `${first!.uid}:${first!.question!.eventId}`])
})

/** A first check at T0 whose read of the storage fails; later ones read it. */
async function startUnread(stored?: unknown) {
  const n = start(stored)
  const get = n.host.orca.storage.get
  n.host.orca.storage.get = offline
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual(n.shown(), [ONE_OF_HUB])
  n.host.orca.storage.get = get
  await n.clock.advance(1000)
  return n
}

test('#20 AC-3: what was told before the storage could be read is saved by a later check with nothing new to tell', async () => {
  const n = await startUnread()
  await n.notifier.check(hub(), settingsOf())
  await n.notifier.idle()
  assert.deepEqual(n.host.storage.get('notify.v1'), { schema: 1, sent: { [`${first!.uid}:${first!.question!.eventId}`]: T0 } })

  const again = start(n.host.storage.get('notify.v1'))
  await again.clock.advance(LATER)
  await again.notifier.check(hub(), settingsOf())
  assert.equal(n.shown().length + again.shown().length, 1)
})

for (const [what, storedAt] of [['an older', T0 - LATER], ['a future', T0 + LATER]] as const) {
  test(`#20 AC-2: ${what} time read late does not replace the time told, so the ten minutes go on over a restart`, async () => {
    const key = `${first!.uid}:${first!.question!.eventId}`
    const n = await startUnread({ schema: 1, sent: { [key]: storedAt } })
    await n.notifier.check(hub(), settingsOf())
    await n.notifier.idle()
    assert.deepEqual(n.host.storage.get('notify.v1'), { schema: 1, sent: { [key]: T0 } })
    await n.notifier.check(hub(0, 14), settingsOf())
    assert.equal(n.shown().length, 1, 'held in the same session too')

    const again = start(n.host.storage.get('notify.v1'))
    const check = () => again.notifier.check(staleOnly(hub(0, 14), second!.uid), settingsOf())
    await again.clock.advance(2000)
    await check()
    await again.clock.advance(10 * MINUTE - 1 - 2000)
    await check()
    assert.deepEqual(again.shown(), [], 'held at 599,999 ms')
    await again.clock.advance(1)
    await check()
    assert.equal(again.shown().length, 1, 'told at 600,000 ms')
  })
}

test('#20 AC-2: a later time read late that is not in the future replaces the time told', async () => {
  const key = `${first!.uid}:${first!.question!.eventId}`
  const n = await startUnread({ schema: 1, sent: { [key]: T0 + 500 } })
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual(n.host.storage.get('notify.v1'), { schema: 1, sent: { [key]: T0 + 500 } })
})

test('#20 AC-3: a question stored with a future time and read late is not told of again, and its time is kept', async () => {
  const [told, stored] = [first!, second!].map((i) => `${i.uid}:${i.question!.eventId}`)
  const n = await startUnread({ schema: 1, sent: { [stored!]: T0 + LATER } })
  await n.clock.advance(10 * MINUTE)
  await n.notifier.check(hub(0, 14), settingsOf())
  assert.deepEqual(n.shown(), [ONE_OF_HUB])
  assert.deepEqual(n.host.storage.get('notify.v1'), { schema: 1, sent: { [told!]: T0, [stored!]: T0 + LATER } })
})

test('#20: what is not saved yet is not a reason to read the storage while nothing may be told', async () => {
  for (const patch of [{ notifyStaleDecisions: false }, { demoData: true }]) {
    const n = await startUnread()
    await n.notifier.check(hub(), settingsOf(patch))
    assert.deepEqual([n.reads, n.host.storage.size], [[], 0])
  }
  const n = await startUnread()
  n.state.stopping = true
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual([n.reads, n.host.storage.size], [[], 0])
})

test('#20 AC-3: a newer schema that is read late stays as it is', async () => {
  const newer = { schema: 2, sent: { something: 'else' } }
  const n = await startUnread(newer)
  await n.notifier.check(hub(), settingsOf())
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual([n.reads, n.shown().length, n.host.storage.get('notify.v1')], [['notify.v1'], 1, newer])
})

test('#20: what cannot be saved is not told of again in the session, and is saved by a later check', async () => {
  const n = start()
  const set = n.host.orca.storage.set
  n.host.orca.storage.set = offline
  await n.notifier.check(hub(), settingsOf())
  await n.clock.advance(LATER)
  await n.notifier.check(hub(), settingsOf())
  assert.equal(n.shown().length, 1)
  assert.ok(n.host.logs.length > 0 && n.host.logs.every((l) => !l.includes('offline')))
  n.host.orca.storage.set = set
  await n.notifier.check(hub(), settingsOf())
  assert.deepEqual(n.host.storage.get('notify.v1'), { schema: 1, sent: { [`${first!.uid}:${first!.question!.eventId}`]: T0 } })
})

function held<T>(answer: T) {
  const gate = Promise.withResolvers<T>()
  return { ask: () => gate.promise, open: () => gate.resolve(answer) }
}

test('#20 AC-2: checks that come one right after another tell of a decision once', async () => {
  const n = start()
  const notification = held({ delivered: true })
  n.host.answers['notifications.show'] = notification.ask()
  const checks = [hub(), hub(MINUTE), hub(0, 14)].map((snapshot) => n.notifier.check(snapshot, settingsOf()))
  await n.clock.advance(0)
  let idle = false
  const waiting = n.notifier.idle().then(() => (idle = true))
  await n.clock.advance(0)
  assert.deepEqual([n.shown().length, idle], [1, false])
  notification.open()
  await Promise.all([...checks, waiting])
  assert.equal(n.shown().length, 1)
})

test('#20: what is told is what is so when the storage was read: newer snapshots and settings count', async () => {
  const changes: [string, (n: ReturnType<typeof start>) => unknown][] = [
    ['answered', (n) => n.notifier.check({ ...hub(), signals: [] }, settingsOf())],
    ['turned off', (n) => n.notifier.check(hub(), settingsOf({ notifyStaleDecisions: false }))],
    ['demo data', (n) => n.notifier.check(hub(), settingsOf({ demoData: true }))],
    ['stopping', (n) => (n.state.stopping = true)],
  ]
  for (const [what, change] of changes) {
    const n = start()
    const stored = held(null)
    n.host.orca.storage.get = stored.ask
    void n.notifier.check(hub(), settingsOf())
    await n.clock.advance(0)
    void change(n)
    stored.open()
    await n.notifier.idle()
    assert.deepEqual([n.shown(), n.host.storage.size], [[], 0], what)
  }
})

test('#20: a notification shown while the worker stops is still saved, and nothing is told after', async () => {
  const n = start()
  const notification = held({ delivered: true })
  n.host.answers['notifications.show'] = notification.ask()
  void n.notifier.check(hub(), settingsOf())
  await n.clock.advance(0)
  n.state.stopping = true
  notification.open()
  await n.notifier.idle()
  assert.equal(keysOf(n).length, 1)
  await n.clock.advance(LATER)
  await n.notifier.check(hub(0, 14), settingsOf())
  assert.equal(n.shown().length, 1)
})
