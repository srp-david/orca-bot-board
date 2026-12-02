// The panel against the real worker over the fake host: both sides keep the same promise
// (docs/design.md 9).
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { bootPanel, type Panel, type PanelEnv } from '../src/panel/main.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import activate, { deactivate, setWorkerDeps } from '../src/worker.ts'
import { FakeDocument, asDocument } from './panel-fakes.ts'
import { MINUTE, SECOND, createFakeClock, type FakeClock } from './schedule-fakes.ts'
import { loadFixture } from './snapshot-fixtures.ts'
import { createFakeOrca, createFixtureReader } from './worker-fakes.ts'

const hub = loadFixture('hub')

let clock: FakeClock
let panel: Panel | undefined

afterEach(async () => {
  panel?.dispose()
  const stopping = deactivate().catch(() => undefined)
  await clock.advance(MINUTE)
  await stopping
  setWorkerDeps(null)
  setLanguage('ko')
})

async function openOnWorker(settings: Record<string, unknown>) {
  clock = createFakeClock(hub.baseTime)
  const reader = createFixtureReader(clock, hub)
  setWorkerDeps({ clock, reader: () => reader, loadDemo: async () => structuredClone(hub), locale: () => 'ko-KR', relationsSource: null })
  const host = createFakeOrca(settings)
  const listeners = new Map<string, (payload: unknown) => void>()
  const { post } = host.orca.panels
  host.orca.panels.post = (event, payload) => {
    post(event, payload)
    listeners.get(event)?.(payload)
  }
  await activate(host.orca as never)

  const failures: string[] = []
  const document = new FakeDocument()
  panel = bootPanel({
    orca: {
      locale: 'ko-KR',
      plugin: {
        request: (name: string, input?: unknown) =>
          host.request(name, input).catch((error: Error) => {
            failures.push(`${name}: ${error.message}`)
            throw error
          }),
        on(event: string, handler: (payload: unknown) => void) {
          listeners.set(event, handler)
          return { dispose: () => void listeners.delete(event) }
        },
      },
      storage: host.orca.storage,
      settings: host.orca.settings,
    },
    document: asDocument(document),
    panelId: 'board-1a2b',
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame: (cb: () => void) => void clock.setTimeout(cb, 0),
  } as unknown as PanelEnv)
  await clock.advance(0)
  return { root: document.body, host, reader, failures }
}

const status = (root: FakeDocument['body']) => root.byRole('status')[0].textContent

test('demo data: the worker answers everything the panel asks, and the demo is drawn', async () => {
  const p = await openOnWorker({ demoData: true })
  await clock.advance(31 * SECOND)
  assert.deepEqual(p.failures, [])
  assert.equal(p.reader.calls.length, 0)
  assert.equal(p.root.byClass('score-needsYou')[0].accessibleName(), '결정 대기 4건')
  assert.equal(p.root.byClass('updated')[0].textContent, '31초 전')
  assert.equal(status(p.root), '')
  p.root.byRole('tab')[1].click()
  await clock.advance(0)
  assert.equal((p.host.storage.get('ui.v1') as { tab: string }).tab, 'board')
})

test('real reads: the worker sees the panel as shown, and what it reads arrives without opening again', async () => {
  const p = await openOnWorker({})
  await clock.advance(60 * SECOND)
  assert.deepEqual(p.failures, [])
  assert.equal(p.root.byClass('score-needsYou')[0].accessibleName(), '결정 대기 4건')
  assert.deepEqual(await p.host.request('presence.report', { panelId: 'other' }), { tier: 'visible' })
  p.root.onlyButton('새로고침').click()
  await clock.advance(5 * SECOND)
  p.root.onlyButton('새로고침').click()
  await clock.advance(1 * SECOND)
  assert.equal(p.root.byClass('updated')[0].textContent, '방금 읽었습니다')
  assert.deepEqual(p.failures, [])
})

test('a CLI that cannot reach Orca is told at once', async () => {
  const p = await openOnWorker({})
  p.reader.failAll(true)
  await clock.advance(60 * SECOND)
  assert.match(status(p.root), /^Orca에 연결하지 못했습니다/)
  p.reader.failAll(false)
  await clock.advance(10 * MINUTE)
  assert.equal(status(p.root), '')
})
