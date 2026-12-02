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

function start() {
  const clock = createFakeClock(T0)
  const host = createFakeOrca()
  const reads: string[] = []
  const get = host.orca.storage.get
  host.orca.storage.get = async (key) => {
    reads.push(key)
    return await get(key)
  }
  const { storage, log } = host.orca
  const notifier = createNotifier({ host: host.orca.host as never, storage, clock, log, stopping: () => false })
  const shown = () => host.callsOf('notifications.show').map((c) => c.params as { title: string; body: string })
  return { clock, host, reads, notifier, shown }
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
