// The panel against the real worker over the fake host: both sides keep the same promise
// (docs/design.md 9).
import assert from 'node:assert/strict'
import { afterEach, test, type TestContext } from 'node:test'
import { SAVE_DEBOUNCE_MS, type LayoutAnswer } from '../src/board/layout-store.ts'
import type { Layout } from '../src/board/layout.ts'
import { bootPanel, type Panel, type PanelEnv } from '../src/panel/main.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import activate, { deactivate, setWorkerDeps } from '../src/worker.ts'
import { FakeDocument, asDocument } from './panel-fakes.ts'
import { MINUTE, SECOND, createFakeClock, type FakeClock } from './schedule-fakes.ts'
import { loadFixture, type Fixture } from './snapshot-fixtures.ts'
import { createFakeOrca, createFixtureReader } from './worker-fakes.ts'

const hub = loadFixture('hub')

let clock: FakeClock
const panels: Panel[] = []

afterEach(async () => {
  for (const panel of panels.splice(0)) panel.dispose()
  const stopping = deactivate().catch(() => undefined)
  await clock.advance(MINUTE)
  await stopping
  setWorkerDeps(null)
  setLanguage('ko')
})

async function startWorker(settings: Record<string, unknown>, demo: Fixture = hub) {
  clock = createFakeClock(hub.baseTime)
  const reader = createFixtureReader(clock, hub)
  setWorkerDeps({ clock, reader: () => reader, loadDemo: async () => structuredClone(demo), locale: () => 'ko-KR', relationsSource: null })
  const host = createFakeOrca(settings)
  const listeners = new Set<(event: string, payload: unknown) => void>()
  const { post } = host.orca.panels
  host.orca.panels.post = (event, payload) => {
    post(event, payload)
    for (const listener of listeners) listener(event, payload)
  }
  await activate(host.orca as never)
  return { host, reader, listeners }
}

async function openPanel({ host, listeners }: Awaited<ReturnType<typeof startWorker>>) {
  const failures: string[] = []
  const document = new FakeDocument()
  const panel = bootPanel({
    orca: {
      locale: 'ko-KR',
      plugin: {
        request: (name: string, input?: unknown) =>
          host.request(name, input).catch((error: Error) => {
            failures.push(`${name}: ${error.message}`)
            throw error
          }),
        on(event: string, handler: (payload: unknown) => void) {
          const listener = (posted: string, payload: unknown) => posted === event && handler(payload)
          listeners.add(listener)
          return { dispose: () => void listeners.delete(listener) }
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
  panels.push(panel)
  await clock.advance(0)
  return { root: document.body, document, panel, failures }
}

async function openOnWorker(settings: Record<string, unknown>) {
  const worker = await startWorker(settings)
  return { ...worker, ...(await openPanel(worker)) }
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

async function openEditing(worker: Awaited<ReturnType<typeof startWorker>>) {
  const p = await openPanel(worker)
  p.root.byRole('tab')[1].click()
  p.root.onlyButton('편집 🔒').click()
  const shown = (className: string) => p.root.byClass(className).filter((n) => n.shown())
  const node = (name: string) => shown('bot-node').find((n) => n.byClass('bot-name')[0].textContent === name)!
  const press = async (...names: string[]) => {
    for (const name of names) {
      p.root.onlyButton(name).click()
      await clock.advance(0)
    }
  }
  const layout = () => {
    const { mode, groups, bots } = p.panel.state().layout!
    return { mode, groups, bots: Object.fromEntries(Object.entries(bots).map(([id, { parent, group, order }]) => [id, { parent, group, order }])) }
  }
  return {
    ...p, shown, press, layout,
    headings: () => shown('section-title').map((h) => h.visibleText()),
    offers: (name: string) => p.root.all((n) => n.tagName === 'BUTTON' && n.shown()).some((n) => n.accessibleName() === name),
    makeGroup: async (name: string) => {
      await press('그룹 +')
      shown('sheet-input')[0].value = name
      await press('만들기')
    },
    names: () => shown('bot-node').map((n) => n.byClass('bot-name')[0].textContent),
    node,
    drag: async (from: string, to: string, down = 0.5) => {
      const at = (name: string, part: number) => {
        const { left, top, width, height } = node(name).style
        const [x, y, w, h] = [left, top, width, height].map((v) => Number(v.replace('px', '')))
        return { pointerId: 1, pointerType: 'mouse', button: 0, clientX: x + w / 2, clientY: y + h * part }
      }
      const [handle] = node(from).byClass('edit-handle')
      handle.fire('pointerdown', at(from, 0.5))
      handle.fire('pointermove', at(to, down))
      handle.fire('pointerup', at(to, down))
      await clock.advance(0)
    },
  }
}

test('what one panel edits, the other shows: groups, moves, reset and restore', async () => {
  const worker = await startWorker({ demoData: true })
  const one = await openEditing(worker)
  const two = await openEditing(worker)
  const both = (look: unknown) => {
    assert.deepEqual(one.layout(), look)
    assert.deepEqual(two.layout(), look)
    assert.deepEqual(two.headings(), one.headings())
    assert.deepEqual([one.failures, two.failures], [[], []])
  }
  await one.makeGroup('운영')
  both(one.layout())
  assert.ok(two.headings().includes('운영 (0)'))
  const [a, b] = ['bot-a', 'bot-b'].map((name) => one.panel.state().snapshot!.bots.find((bot) => bot.name === name)!.id)
  await one.drag('bot-b', 'bot-a')
  assert.equal(two.layout().bots[b].parent, a)
  await two.press('bot-a 편집 메뉴', '그룹으로…', '운영')
  assert.deepEqual([one.layout().bots[a], one.layout().bots[b].parent], [{ parent: null, group: 'g-1', order: 0 }, a], 'with what is under it')
  const before = one.layout()
  both(before)
  await two.press('자동 추론으로 초기화', '초기화')
  both({ mode: 'auto', groups: [], bots: {} })
  assert.deepEqual([two.offers('되돌리기'), one.offers('되돌리기'), one.offers('실행 취소')], [true, false, false])
  await two.press('되돌리기')
  both(before)
  assert.equal(two.offers('되돌리기'), false)
})

/** The layout store of the worker has timers of its own, not those of the fake clock. */
function layoutTimers(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return async () => {
    await clock.advance(0)
    t.mock.timers.tick(SAVE_DEBOUNCE_MS)
    await clock.advance(0)
  }
}

function idleBots(...names: string[]): Fixture {
  const { baseTime, responses } = loadFixture('flat')
  const list = responses['bot list --json'] as { result: { bots: { name: string }[] } }
  const bots = names.map((name) => list.result.bots.find((bot) => bot.name === name)!)
  return { baseTime, responses: { 'bot list --json': { ...list, result: { ...list.result, bots } } } }
}

type Editing = Awaited<ReturnType<typeof openEditing>>

for (const [how, move] of [
  ['a drop in the gap between B and C, at B', (p: Editing) => p.drag('bot-a', 'bot-b', 0.95)],
  ['a drop in the gap between B and C, at C', (p: Editing) => p.drag('bot-a', 'bot-c', 0.05)],
  ['down in its menu', (p: Editing) => p.press('bot-a 편집 메뉴', '아래로')],
  ['Alt with down', (p: Editing) => void p.node('bot-a').fire('keydown', { key: 'ArrowDown', altKey: true })],
] as const) {
  test(`the first move on an automatic board starts from the order that was drawn: ${how}`, async (t) => {
    const saveDue = layoutTimers(t)
    const worker = await startWorker({ demoData: true }, idleBots('bot-c', 'bot-b', 'bot-a'))
    const p = await openEditing(worker)
    const other = await openEditing(worker)
    assert.deepEqual(p.panel.state().snapshot!.bots.map((b) => b.name), ['bot-c', 'bot-b', 'bot-a'])
    assert.deepEqual(p.names(), ['bot-a', 'bot-b', 'bot-c'])
    await move(p)
    await saveDue()
    assert.deepEqual([p.names(), other.names()], [['bot-b', 'bot-a', 'bot-c'], ['bot-b', 'bot-a', 'bot-c']])
    const stored = worker.host.storage.get('layout.v1') as Layout
    assert.equal(stored.rev, 1)
    const { bots } = p.panel.state().snapshot!
    const placeOf = (name: string) => stored.bots[bots.find((b) => b.name === name)!.id].order
    assert.deepEqual(['bot-b', 'bot-a', 'bot-c'].map(placeOf), [0, 1, 2])
    assert.deepEqual([...p.failures, ...other.failures], [])
  })
}

test('an edit made over an older layout gives way to the other panel', async () => {
  const worker = await startWorker({ demoData: true })
  const one = await openEditing(worker)
  const two = await openEditing(worker)
  await one.makeGroup('하나')
  const listening = [...worker.listeners]
  worker.listeners.clear()
  await one.makeGroup('둘')
  assert.deepEqual(two.headings().includes('둘 (0)'), false, 'the second panel has not heard of it')
  for (const listener of listening) worker.listeners.add(listener)
  await two.makeGroup('셋')
  assert.match(two.failures.join(), /conflict/)
  assert.deepEqual(two.layout().groups.map((g) => g.name), ['하나', '둘'])
  assert.deepEqual(two.layout(), one.layout())
})

test('the layout outlives the panel and the worker, and the panel that opens then is locked', async () => {
  const worker = await startWorker({ demoData: true })
  const first = await openEditing(worker)
  await first.makeGroup('운영')
  await first.drag('bot-b', 'bot-a')
  const before = first.layout()
  first.panel.dispose()
  const stopping = deactivate()
  await clock.advance(MINUTE)
  await stopping
  assert.equal((worker.host.storage.get('layout.v1') as { mode: string }).mode, 'manual')
  await activate(worker.host.orca as never)
  const again = await openPanel(worker)
  again.root.byRole('tab')[1].click()
  assert.equal(again.panel.state().editing, false)
  assert.ok(again.root.onlyButton('편집 🔒'))
  assert.deepEqual(again.root.byClass('edit-handle').filter((n) => n.shown()), [])
  again.panel.dispose()
  const editing = await openEditing(worker)
  assert.deepEqual(editing.layout(), before)
  assert.equal(editing.offers('실행 취소'), false, 'what could be undone went with the panel')
  await editing.makeGroup('다음')
  assert.deepEqual(editing.failures, [])
})

function breakDisk(host: Awaited<ReturnType<typeof startWorker>>['host']) {
  const disk = { full: true }
  const { set } = host.orca.storage
  host.orca.storage.set = async (key, value) => {
    if (disk.full && key === 'layout.v1') throw new Error('disk full')
    await set(key, value)
  }
  return disk
}

const NOT_SAVED = '배치를 저장하지 못했습니다'

/** Which write of which worker a post tells of. */
function toldBy(post: unknown): { saveSeq: number; saveWorker: string } {
  const { saveSeq, saveWorker } = post as { saveSeq: number; saveWorker: string }
  assert.deepEqual([typeof saveSeq, typeof saveWorker], ['number', 'string'])
  return { saveSeq, saveWorker }
}

test('a layout that cannot be written is kept on both panels and told on both, until it is written', async (t) => {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const disk = breakDisk(worker.host)
  const one = await openEditing(worker)
  const two = await openEditing(worker)
  const told = (...panels: Editing[]) => panels.map((p) => [p.panel.state().saveFailed, status(p.root)])
  await one.makeGroup('검토')
  assert.deepEqual(told(one, two), [[false, ''], [false, '']], 'it is not written yet')
  await saveDue()
  assert.deepEqual(told(one, two), [[true, NOT_SAVED], [true, NOT_SAVED]])
  assert.deepEqual([one, two].map((p) => p.layout().groups.map((g) => g.name)), [['검토'], ['검토']], 'nothing is taken back')
  assert.equal(worker.host.storage.has('layout.v1'), false)

  const late = await openEditing(worker)
  assert.deepEqual(told(late), [[true, NOT_SAVED]], 'a panel opened later is told too')

  disk.full = false
  await two.makeGroup('다음')
  assert.deepEqual(told(one, two, late), [[true, NOT_SAVED], [true, NOT_SAVED], [true, NOT_SAVED]], 'taken, but not written yet')
  await saveDue()
  assert.deepEqual(told(one, two, late), [[false, ''], [false, ''], [false, '']])
  const stored = worker.host.storage.get('layout.v1') as Layout
  assert.deepEqual(stored.groups.map((g) => g.name), ['검토', '다음'])

  const failure = worker.host.postsOf('layout.changed').find((payload) => (payload as { saveFailed?: number }).saveFailed === 1)
  assert.equal((failure as { rev: number }).rev, stored.rev - 1)
  for (const listener of worker.listeners) listener('layout.changed', failure)
  await clock.advance(0)
  assert.deepEqual(told(one, two, late), [[false, ''], [false, ''], [false, '']], 'a failure of an older rev that comes late')
  assert.deepEqual([one.offers('실행 취소'), two.offers('실행 취소')], [false, true], 'the panel that edited last')
  assert.deepEqual([...one.failures, ...two.failures, ...late.failures], [])
})

test('past messages that cannot be read now do not take back that the layout is not written, not for a moment', async (t) => {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  breakDisk(worker.host)
  const p = await openEditing(worker)
  await p.makeGroup('검토')
  await saveDue()
  const [line] = p.root.byRole('status')
  const { request } = worker.host
  worker.host.request = async (name, input) => {
    if (name === 'item.history') throw Object.assign(new Error('unavailable: the item could not be read now'), { code: 'unavailable' })
    return await request(name, input)
  }
  const told = line.textWrites
  p.root.byRole('tab')[0].click()
  p.root.byClass('decision-card')[0].onlyButton('지난 대화 보기').click()
  await clock.advance(0)
  assert.deepEqual([p.panel.state().connection, p.panel.state().saveFailed, line.textContent], ['connected', true, NOT_SAVED])
  assert.equal(line.textWrites, told, 'a screen reader hears it once')
})

test('a worker that started again without the unwritten layout is listened to from its own revs on', async (t) => {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const p = await openEditing(worker)
  await p.makeGroup('저장됨')
  await saveDue()
  const disk = breakDisk(worker.host)
  for (const name of ['하나', '둘', '셋']) await p.makeGroup(name)
  await saveDue()
  assert.equal(p.panel.state().saveFailed, true)
  const stopping = deactivate().catch(() => undefined)
  await clock.advance(MINUTE)
  await stopping
  await activate(worker.host.orca as never)
  await p.makeGroup('새것')
  assert.deepEqual(p.layout().groups.map((g) => g.name), ['저장됨'], 'a conflict: the worker has what was written')
  assert.equal(p.panel.state().saveFailed, false, 'what is shown is what is on the disk')
  await p.makeGroup('새것')
  await saveDue()
  assert.equal(p.panel.state().saveFailed, true)
  disk.full = false
  await p.makeGroup('또')
  await saveDue()
  assert.equal(p.panel.state().saveFailed, false)
})

test('a write that failed before a newer one worked stays past when the same worker is connected to again', async (t) => {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const disk = breakDisk(worker.host)
  const p = await openEditing(worker)
  await p.makeGroup('하나')
  await saveDue()
  assert.equal(p.panel.state().saveFailed, true)
  const failure = worker.host.postsOf('layout.changed').at(-1)
  assert.deepEqual(failure, { ...toldBy(failure), rev: 1, saveFailed: 1 })
  disk.full = false
  await p.makeGroup('둘')
  await saveDue()
  assert.equal(p.panel.state().saveFailed, false)

  const late = async () => {
    for (const listener of worker.listeners) listener('layout.changed', failure)
    await clock.advance(0)
  }
  const reading = Promise.withResolvers<void>()
  const { request } = worker.host
  worker.host.request = async (name, input) => {
    if (name === 'item.history') throw Object.assign(new Error('unavailable: the item could not be read now'), { code: 'unavailable' })
    if (name === 'layout.get') await reading.promise
    return await request(name, input)
  }
  const told = () => [p.panel.state().connection, p.panel.state().saveFailed, status(p.root)]
  p.root.byRole('tab')[0].click()
  p.root.byClass('decision-card')[0].onlyButton('지난 대화 보기').click()
  await clock.advance(0)
  await late()
  assert.deepEqual(told(), ['connected', false, ''], 'while it is connected to')
  reading.resolve()
  await clock.advance(0)
  await late()
  assert.deepEqual(told(), ['connected', false, ''], 'after that')
  assert.equal((worker.host.storage.get('layout.v1') as Layout).rev, 2)
})

/** A worker that wrote rev 1, failed with rev 4 and started again, and the panel that stayed open. It reads no layout before `read()`. */
async function restartedBehindPanel(t: TestContext, noticed: boolean) {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const p = await openEditing(worker)
  await p.makeGroup('저장됨')
  await saveDue()
  const disk = breakDisk(worker.host)
  for (const name of ['하나', '둘', '셋']) await p.makeGroup(name)
  await saveDue()
  assert.deepEqual([p.panel.state().layout!.rev, p.panel.state().saveFailed], [4, true])
  await deactivate().catch(() => undefined)
  if (noticed) await clock.advance(MINUTE)
  assert.equal(p.panel.state().connection, noticed ? 'unreachable' : 'connected')
  await activate(worker.host.orca as never)

  const reading = Promise.withResolvers<void>()
  const { request } = worker.host
  worker.host.request = async (name, input) => {
    if (name === 'layout.get') await reading.promise
    return await request(name, input)
  }
  const post = (payload: unknown) => {
    for (const listener of worker.listeners) listener('layout.changed', payload)
  }
  return {
    ...p, disk, saveDue, post, host: worker.host,
    edit: (baseRev: number, name: string) => request('layout.apply', { baseRev, op: { kind: 'groupCreate', name } }),
    read: async () => {
      reading.resolve()
      await clock.advance(0)
    },
    told: () => [p.panel.state().layout!.rev, p.panel.state().connection, p.panel.state().saveFailed, status(p.root)],
  }
}

for (const [how, noticed] of [['the panel saw it go', true], ['the panel did not', false]] as const) {
  test(`a worker that started again and could not write a lower rev, before the panel read it, is believed: ${how}`, async (t) => {
    const p = await restartedBehindPanel(t, noticed)
    await p.edit(1, '새 편집')
    await p.saveDue()
    const posts = p.host.postsOf('layout.changed').length
    await p.read()
    const [edited, failure] = p.host.postsOf('layout.changed').slice(-2)
    assert.deepEqual([edited, failure], [{ rev: 2 }, { ...toldBy(failure), rev: 2, saveFailed: 1 }])
    assert.equal(p.host.postsOf('layout.changed').length, posts, 'the answer itself says so')
    assert.deepEqual(p.told(), [2, 'connected', true, NOT_SAVED])
    p.disk.full = false
    await p.makeGroup('다음')
    await p.saveDue()
    assert.deepEqual(p.told(), [3, 'connected', false, ''])
    assert.equal((p.host.storage.get('layout.v1') as Layout).rev, 3)
  })

  test(`a worker that started again and wrote a lower rev, before the panel read it, is believed: ${how}`, async (t) => {
    const p = await restartedBehindPanel(t, noticed)
    p.disk.full = false
    await p.edit(1, '새 편집')
    await p.saveDue()
    assert.equal(p.panel.state().saveFailed, true, 'the panel does not know yet that it started again')
    await p.read()
    assert.deepEqual(p.told(), [2, 'connected', false, ''])
    assert.equal((p.host.storage.get('layout.v1') as Layout).rev, 2)
    p.disk.full = true
    await p.makeGroup('다음')
    await p.saveDue()
    assert.deepEqual(p.told(), [3, 'connected', true, NOT_SAVED], 'and the next failure too')
  })

  test(`a lower rev that a worker that started again fails to write, and then writes, before the panel read it: written: ${how}`, async (t) => {
    const p = await restartedBehindPanel(t, noticed)
    await p.edit(1, '새 편집')
    await p.saveDue()
    const failure = p.host.postsOf('layout.changed').at(-1)
    assert.deepEqual(failure, { ...toldBy(failure), rev: 2, saveFailed: 1 })
    p.disk.full = false
    await p.edit(2, '또')
    await p.saveDue()
    await p.read()
    assert.deepEqual(p.told(), [3, 'connected', false, ''])
    p.post(failure)
    assert.equal(p.panel.state().saveFailed, false, 'of an older rev')
  })

  test(`what a worker told before it started again is past once its layout is read, also when it was told while the panel waited: ${how}`, async (t) => {
    const p = await restartedBehindPanel(t, noticed)
    const failure = p.host.postsOf('layout.changed').at(-1)
    assert.deepEqual(failure, { ...toldBy(failure), rev: 4, saveFailed: 1 })
    p.post({ rev: 1 })
    p.post(failure)
    await p.read()
    assert.deepEqual(p.told(), [1, 'connected', false, ''])
    const [line] = p.root.byRole('status')
    const before = line.textWrites
    p.post(failure)
    await clock.advance(0)
    assert.deepEqual([...p.told(), line.textWrites], [1, 'connected', false, '', before], 'told after that, it is not shown for a moment')
  })

  test(`a write that fails while an answer of an older rev is on its way is not forgotten, not for a moment: ${how}`, async (t) => {
    const p = await restartedBehindPanel(t, noticed)
    const { request } = p.host
    const answering = Promise.withResolvers<void>()
    p.host.request = async (name, input) => {
      const answer = await request(name, input)
      if (name === 'layout.get') await answering.promise
      return answer
    }
    await p.edit(1, '하나')
    await p.read()
    await p.edit(2, '둘')
    await p.saveDue()
    const [line] = p.root.byRole('status')
    const before = line.textWrites
    answering.resolve()
    await clock.advance(0)
    const linked = noticed ? 1 : 0
    assert.deepEqual([...p.told(), line.textWrites], [3, 'connected', true, NOT_SAVED, before + linked])
  })
}

/** A worker whose posts of failed writes are kept back while `hold.on`, to be delivered later. */
async function failuresHeld(t: TestContext) {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const disk = breakDisk(worker.host)
  const { post } = worker.host.orca.panels
  const held: { rev: number }[] = []
  const hold = { on: false }
  worker.host.orca.panels.post = (event, payload) => {
    if (hold.on && event === 'layout.changed' && (payload as { saveFailed?: number }).saveFailed === 1) held.push(payload as { rev: number })
    else post(event, payload)
  }
  const { request } = worker.host
  worker.host.request = async (name, input) => {
    if (name === 'item.history') throw Object.assign(new Error('unavailable: the item could not be read now'), { code: 'unavailable' })
    return await request(name, input)
  }
  const p = await openEditing(worker)
  return {
    ...p, worker, disk, saveDue, hold, held,
    /** Holds the last failure that was told, once more. */
    tellAgainLater: () => {
      assert.equal(held.length, 0, 'the worker itself tells of a write once')
      held.push(worker.host.postsOf('layout.changed').findLast((payload) => (payload as { saveFailed?: number }).saveFailed === 1) as { rev: number })
    },
    makeGroup: async (name: string) => {
      p.root.byRole('tab')[1].click()
      await p.makeGroup(name)
    },
    reconnect: async () => {
      p.root.byRole('tab')[0].click()
      p.root.byClass('decision-card')[0].onlyButton('지난 대화 보기').click()
      await clock.advance(0)
    },
    deliver: async () => {
      for (const payload of held.splice(0)) post('layout.changed', payload as never)
      await clock.advance(0)
    },
    written: () => (worker.host.storage.get('layout.v1') as Layout | undefined)?.rev ?? 0,
    told: () => [p.panel.state().layout!.rev, p.panel.state().connection, p.panel.state().saveFailed, status(p.root)],
  }
}

test('a failed write told again, that comes after the next rev was written, does not bring the warning back', async (t) => {
  const p = await failuresHeld(t)
  await p.makeGroup('하나')
  await p.saveDue()
  assert.deepEqual(p.told(), [1, 'connected', true, NOT_SAVED])
  p.disk.full = false
  p.hold.on = true
  await p.makeGroup('둘')
  p.tellAgainLater()
  const late = p.held.map(({ rev }) => rev)
  assert.equal(late.length, 1)
  await p.saveDue()
  assert.deepEqual(p.told(), [2, 'connected', false, ''])
  await p.reconnect()
  assert.deepEqual(p.told(), [2, 'connected', false, ''])
  await p.deliver()
  assert.deepEqual([...p.told(), p.written()], [2, 'connected', false, '', 2])
  assert.deepEqual(late, [1], 'of the write that failed, not of the edit that was not written yet')
  p.hold.on = false
  p.disk.full = true
  await p.makeGroup('셋')
  await p.saveDue()
  assert.deepEqual([...p.told(), p.written()], [3, 'connected', true, NOT_SAVED, 2], 'a write that does fail is told')
})

test('a failed write told again that comes after the next rev failed too: the warning stays', async (t) => {
  const p = await failuresHeld(t)
  await p.makeGroup('하나')
  await p.saveDue()
  p.hold.on = true
  await p.makeGroup('둘')
  p.tellAgainLater()
  p.hold.on = false
  await p.saveDue()
  assert.equal(p.held.length, 1)
  await p.deliver()
  assert.deepEqual([...p.told(), p.written()], [2, 'connected', true, NOT_SAVED, 0])
  await p.reconnect()
  assert.deepEqual(p.told(), [2, 'connected', true, NOT_SAVED])
})

for (const [how, rev] of [['nothing yet', 1], ['the same rev', 2]] as const) {
  test(`a failed write of a worker that is gone, told late, does not bring the warning back after the next worker wrote ${how}`, async (t) => {
    const p = await failuresHeld(t)
    p.disk.full = false
    await p.makeGroup('저장됨')
    await p.saveDue()
    p.disk.full = true
    await p.makeGroup('저장 안 됨')
    await p.saveDue()
    p.hold.on = true
    await p.reconnect()
    p.tellAgainLater()
    assert.deepEqual(p.held.map((payload) => payload.rev), [2])
    await deactivate().catch(() => undefined)
    await clock.advance(MINUTE)
    p.hold.on = false
    p.disk.full = false
    await activate(p.worker.host.orca as never)
    await clock.advance(MINUTE)
    assert.deepEqual(p.told(), [1, 'connected', false, ''])
    if (rev === 2) {
      await p.makeGroup('다른 편집')
      await p.saveDue()
    }
    assert.deepEqual(p.told(), [rev, 'connected', false, ''])
    await p.deliver()
    assert.deepEqual([...p.told(), p.written()], [rev, 'connected', false, '', rev])
    p.disk.full = true
    await p.makeGroup('다음')
    await p.saveDue()
    assert.deepEqual([...p.told(), p.written()], [rev + 1, 'connected', true, NOT_SAVED, rev])
  })
}

test('a failed write of a worker that is gone, that the panel hears of only after it read the layout of the next one, is checked with that one', async (t) => {
  const p = await failuresHeld(t)
  p.disk.full = false
  await p.makeGroup('저장됨')
  await p.saveDue()
  p.disk.full = true
  p.hold.on = true
  await p.makeGroup('저장 안 됨')
  await p.saveDue()
  assert.deepEqual([p.held.map(({ rev }) => rev), p.told()], [[2], [2, 'connected', false, '']])
  await deactivate().catch(() => undefined)
  await clock.advance(MINUTE)
  p.hold.on = false
  await activate(p.worker.host.orca as never)
  await clock.advance(MINUTE)
  assert.deepEqual(p.told(), [1, 'connected', false, ''])
  await p.deliver()
  assert.deepEqual([...p.told(), p.written()], [1, 'connected', false, '', 1])
  await p.makeGroup('다음')
  await p.saveDue()
  assert.deepEqual([...p.told(), p.written()], [2, 'connected', true, NOT_SAVED, 1])
})

test('a write that fails while an answer of an older rev of the same worker is on its way is told', async (t) => {
  const p = await failuresHeld(t)
  p.disk.full = false
  await p.makeGroup('저장됨')
  await p.saveDue()
  p.disk.full = true
  const answering = Promise.withResolvers<void>()
  const { request } = p.worker.host
  p.worker.host.request = async (name, input) => {
    const answer = await request(name, input)
    if (name === 'layout.get') await answering.promise
    return answer
  }
  for (const listener of p.worker.listeners) listener('layout.changed', { rev: 1 })
  await clock.advance(0)
  await request('layout.apply', { baseRev: 1, op: { kind: 'groupCreate', name: '다른 패널' } })
  await p.saveDue()
  answering.resolve()
  await clock.advance(0)
  assert.deepEqual([...p.told(), p.written()], [2, 'connected', true, NOT_SAVED, 1])
})

test('a failed write of a worker that is gone, that the panel first hears of while it reads the layout of the next one, is past', async (t) => {
  const p = await failuresHeld(t)
  p.disk.full = false
  await p.makeGroup('저장됨')
  await p.saveDue()
  p.disk.full = true
  p.hold.on = true
  await p.makeGroup('저장 안 됨')
  await p.saveDue()
  await deactivate().catch(() => undefined)
  await activate(p.worker.host.orca as never)
  const reading = Promise.withResolvers<void>()
  const { request } = p.worker.host
  p.worker.host.request = async (name, input) => {
    const answer = await request(name, input)
    if (name === 'layout.get') await reading.promise
    return answer
  }
  for (const listener of p.worker.listeners) listener('layout.changed', { rev: 1 })
  await clock.advance(0)
  await p.deliver()
  reading.resolve()
  await clock.advance(0)
  assert.deepEqual([...p.told(), p.written()], [1, 'connected', false, '', 1])
})

for (const full of [true, false]) {
  test(`a worker that started again behind the panel, and ${full ? 'fails to write' : 'writes'} the rev the panel knows as failed, is believed`, async (t) => {
    const p = await failuresHeld(t)
    await p.makeGroup('저장 안 됨')
    await p.saveDue()
    assert.deepEqual(p.told(), [1, 'connected', true, NOT_SAVED])
    await deactivate().catch(() => undefined)
    p.disk.full = full
    await activate(p.worker.host.orca as never)
    await p.worker.host.request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: '다른 패널' } })
    await p.saveDue()
    assert.deepEqual([...p.told(), p.written()], full ? [1, 'connected', true, NOT_SAVED, 0] : [1, 'connected', false, '', 1])
    p.disk.full = !full
    await p.makeGroup('다음')
    await p.saveDue()
    assert.deepEqual([...p.told(), p.written()], full ? [2, 'connected', false, '', 2] : [2, 'connected', true, NOT_SAVED, 1])
  })
}

test('a lower rev that a worker that started again could not write is told also when the panel reads a higher rev first', async (t) => {
  const p = await restartedBehindPanel(t, true)
  await p.edit(1, '하나')
  await p.saveDue()
  for (const rev of [2, 3, 4, 5]) await p.edit(rev, `다음 ${rev}`)
  await p.read()
  assert.deepEqual(p.told(), [6, 'connected', true, NOT_SAVED])
})

test('what another panel saved after the worker started again, under a rev this panel knew, is not undone here', async (t) => {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const one = await openEditing(worker)
  await one.makeGroup('바탕')
  await saveDue()
  const disk = breakDisk(worker.host)
  await one.makeGroup('저장 안 됨')
  await saveDue()
  assert.equal(one.offers('실행 취소'), true)
  await deactivate().catch(() => undefined)
  disk.full = false
  await activate(worker.host.orca as never)
  const two = await openEditing(worker)
  await two.makeGroup('다른 패널')
  await saveDue()
  const stored = () => worker.host.storage.get('layout.v1') as Layout
  const told = (...panels: Editing[]) => panels.map((p) => p.layout().groups.map((g) => g.name))
  assert.deepEqual(stored().groups.map((g) => [g.id, g.name]), [['g-1', '바탕'], ['g-2', '다른 패널']])
  assert.deepEqual(told(one, two), [['바탕', '다른 패널'], ['바탕', '다른 패널']])
  assert.deepEqual([one.offers('실행 취소'), two.offers('실행 취소')], [false, true])
  one.root.byRole('tabpanel').find((n) => n.shown())!.fire('keydown', { key: 'z', ctrlKey: true })
  await clock.advance(0)
  await saveDue()
  assert.deepEqual(stored().groups.map((g) => g.name), ['바탕', '다른 패널'])
  await two.press('실행 취소')
  await saveDue()
  assert.deepEqual(stored().groups.map((g) => g.name), ['바탕'])
})

test('a worker that stops tells no more how its saves went, also when a panel asked for the layout just before', async (t) => {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const disk = breakDisk(worker.host)
  const p = await openEditing(worker)
  await p.makeGroup('검토')
  await saveDue()
  const told = worker.host.postsOf('layout.changed').length
  const answer = assert.rejects(worker.host.request('layout.get'), { code: 'unavailable' })
  const stopping = deactivate()
  disk.full = false
  await answer
  await clock.advance(MINUTE)
  await stopping
  assert.deepEqual(worker.host.postsOf('layout.changed').slice(told), [])
  assert.equal((worker.host.storage.get('layout.v1') as Layout).rev, 1)
})

/** A panel whose rev 2 is not written: connecting again, its `layout.get` gets to the worker just before that worker stops. */
async function stoppedWhileConnecting(t: TestContext, { full }: { full: boolean }) {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const p = await openEditing(worker)
  await p.makeGroup('저장됨')
  await saveDue()
  const disk = breakDisk(worker.host)
  await p.makeGroup('저장 안 됨')
  await saveDue()
  assert.deepEqual([p.panel.state().layout!.rev, p.panel.state().saveFailed], [2, true])
  disk.full = full
  const told = worker.host.postsOf('layout.changed').length
  const { request } = worker.host
  let stopping: Promise<unknown> | null = null
  worker.host.request = async (name, input) => {
    if (name === 'item.history') throw Object.assign(new Error('unavailable: the item could not be read now'), { code: 'unavailable' })
    const answer = request(name, input)
    if (name === 'layout.get') stopping ??= deactivate().catch((error: unknown) => error)
    return await answer
  }
  p.root.byRole('tab')[0].click()
  p.root.byClass('decision-card')[0].onlyButton('지난 대화 보기').click()
  await clock.advance(0)
  return {
    ...p,
    stopped: () => stopping,
    toldSince: () => worker.host.postsOf('layout.changed').slice(told),
    written: () => (worker.host.storage.get('layout.v1') as Layout).rev,
    seen: () => [p.panel.state().layout!.rev, p.panel.state().connection, p.panel.state().saveFailed],
    startAgain: async () => {
      await activate(worker.host.orca as never)
      await clock.advance(MINUTE)
    },
  }
}

test('a worker that stops while a panel connects does not end the warning of a layout that stays unwritten; the one after it does', async (t) => {
  const p = await stoppedWhileConnecting(t, { full: true })
  assert.match(String(await p.stopped()), /disk full/)
  await clock.advance(MINUTE)
  assert.deepEqual([p.seen(), p.written(), p.toldSince()], [[2, 'unreachable', true], 1, []])
  await p.startAgain()
  assert.deepEqual([p.seen(), status(p.root)], [[1, 'connected', false], ''], 'what is shown is what is on the disk')
  p.root.byRole('tab')[1].click()
  await p.makeGroup('다음')
  t.mock.timers.tick(SAVE_DEBOUNCE_MS)
  await clock.advance(0)
  assert.deepEqual([p.seen(), status(p.root), p.written()], [[2, 'connected', true], NOT_SAVED, 1], 'and its own failure is told')
})

test('a worker that stops while a panel connects does not end the warning at once when it can write after all; the one after it does', async (t) => {
  const p = await stoppedWhileConnecting(t, { full: false })
  assert.equal(await p.stopped(), undefined)
  await clock.advance(MINUTE)
  assert.deepEqual([p.seen(), p.written(), p.toldSince()], [[2, 'unreachable', true], 2, []])
  await p.startAgain()
  assert.deepEqual([p.seen(), status(p.root)], [[2, 'connected', false], ''])
})

test('a worker that stops answers no layout read of a connected panel either, and the warning stays', async (t) => {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  breakDisk(worker.host)
  const p = await openEditing(worker)
  await p.makeGroup('검토')
  await saveDue()
  const answered: unknown[] = []
  const { request } = worker.host
  worker.host.request = async (name, input) => {
    const answer = await request(name, input)
    if (name === 'layout.get') answered.push(answer)
    return answer
  }
  for (const listener of worker.listeners) listener('layout.changed', { rev: 1 })
  const stopping = deactivate().catch(() => undefined)
  await clock.advance(0)
  assert.deepEqual([answered.length, p.panel.state().connection, p.panel.state().saveFailed], [0, 'unreachable', true])
  await clock.advance(MINUTE)
  await stopping
})

/** A worker that cannot write the layout, and whose panel connects to it again when past messages are asked for. */
async function editedOnFullDisk(t: TestContext) {
  const saveDue = layoutTimers(t)
  const worker = await startWorker({ demoData: true })
  const disk = breakDisk(worker.host)
  const { request } = worker.host
  worker.host.request = async (name, input) => {
    if (name === 'item.history') throw Object.assign(new Error('unavailable: the item could not be read now'), { code: 'unavailable' })
    return await request(name, input)
  }
  const p = await openEditing(worker)
  return {
    ...p, worker, disk, saveDue,
    deliver: async (payload: unknown) => {
      for (const listener of worker.listeners) listener('layout.changed', payload)
      await clock.advance(0)
    },
    startAgain: async () => {
      await activate(worker.host.orca as never)
      await clock.advance(MINUTE)
    },
    reconnect: async () => {
      p.root.byRole('tab')[0].click()
      p.root.byClass('decision-card')[0].onlyButton('지난 대화 보기').click()
      await clock.advance(0)
    },
    posts: () => worker.host.postsOf('layout.changed') as { rev: number; saveFailed?: number; saveSeq?: number; saveWorker?: string }[],
    written: () => (worker.host.storage.get('layout.v1') as Layout | undefined)?.rev ?? 0,
    told: () => [p.panel.state().layout!.rev, p.panel.state().connection, p.panel.state().saveFailed, status(p.root)],
  }
}

for (const heard of [false, true]) {
  test(`a failed write that the worker made good while it stopped is past for the next worker of the same rev, ${heard ? 'told again' : 'first told'} late`, async (t) => {
    const p = await editedOnFullDisk(t)
    const { post } = p.worker.host.orca.panels
    const held: unknown[] = []
    p.worker.host.orca.panels.post = (event, payload) => {
      if (!heard && event === 'layout.changed' && (payload as { saveFailed?: number }).saveFailed === 1) held.push(payload)
      else post(event, payload)
    }
    await p.makeGroup('최종 저장될 그룹')
    await p.saveDue()
    p.worker.host.orca.panels.post = post
    if (heard) held.push(p.posts().findLast((payload) => payload.saveFailed === 1))
    assert.deepEqual([held.length, p.panel.state().saveFailed, p.written()], [1, heard, 0])
    p.disk.full = false
    const before = p.posts().length
    await deactivate()
    assert.equal(p.posts().length, before, 'a worker that stops tells nothing')
    await clock.advance(MINUTE)
    await p.startAgain()
    assert.deepEqual([...p.told(), p.written()], [1, 'connected', false, '', 1])
    const [line] = p.root.byRole('status')
    const writes = line.textWrites
    await p.deliver(held[0])
    await clock.advance(MINUTE)
    assert.deepEqual([...p.told(), p.written(), line.textWrites], [1, 'connected', false, '', 1, writes])
    assert.deepEqual(p.layout().groups.map((g) => g.name), ['최종 저장될 그룹'])
    p.disk.full = true
    await p.makeGroup('다음')
    await p.saveDue()
    assert.deepEqual([...p.told(), p.written()], [2, 'connected', true, NOT_SAVED, 1], 'a failure of its own is told')
  })
}

for (const order of ['the answer alone', 'the failure told again after the answer', 'the failure told again before the answer']) {
  test(`connected to again, the same worker whose layout is not written keeps the warning, not for a moment without it: ${order}`, async (t) => {
    const p = await editedOnFullDisk(t)
    await p.makeGroup('미저장 그룹')
    await p.saveDue()
    const before = p.told()
    assert.deepEqual(before, [1, 'connected', true, NOT_SAVED])
    const failure = p.posts().findLast((payload) => payload.saveFailed === 1)
    const { post } = p.worker.host.orca.panels
    p.worker.host.orca.panels.post = (event, payload) => {
      if (event !== 'layout.changed') post(event, payload)
    }
    const answering = Promise.withResolvers<void>()
    const { request } = p.worker.host
    p.worker.host.request = async (name, input) => {
      const answer = await request(name, input)
      if (name === 'layout.get') await answering.promise
      return answer
    }
    const [line] = p.root.byRole('status')
    const writes = line.textWrites
    await p.reconnect()
    if (order.endsWith('before the answer')) await p.deliver(failure)
    answering.resolve()
    await clock.advance(0)
    assert.deepEqual(p.told(), before)
    if (order.endsWith('after the answer')) await p.deliver(failure)
    assert.deepEqual([...p.told(), line.textWrites, p.worker.host.storage.has('layout.v1')], [...before, writes, false])
  })
}

test('layout.get answers how the last write went and which worker made it, and posts nothing', async (t) => {
  const p = await editedOnFullDisk(t)
  const answer = async () => (await p.worker.host.request('layout.get')) as LayoutAnswer
  const { saveState: first, ...layout } = await answer()
  const worker = first?.worker ?? ''
  assert.match(worker, /^[0-9a-f-]{36}$/)
  assert.deepEqual(first, { worker, seq: 0, rev: 0, failed: false })
  assert.deepEqual(Object.keys(layout).sort(), ['bots', 'groups', 'locked', 'mode', 'rev', 'schema', 'updatedAt'])

  await p.makeGroup('하나')
  await p.saveDue()
  const [failure] = p.posts().filter((payload) => payload.saveFailed !== undefined)
  assert.deepEqual(failure, { rev: 1, saveFailed: 1, saveSeq: failure.saveSeq, saveWorker: worker })
  await p.makeGroup('둘')
  const posts = p.posts().length
  const unwritten = await answer()
  assert.deepEqual([unwritten.rev, unwritten.saveState], [2, { worker, seq: failure.saveSeq, rev: 1, failed: true }])
  assert.equal(p.posts().length, posts)
  assert.deepEqual(Object.keys(p.panel.state().layout!).sort(), Object.keys(layout).sort(), 'the panel keeps the layout alone')

  p.disk.full = false
  await p.makeGroup('셋')
  await p.saveDue()
  const written = p.posts().at(-1)!
  assert.deepEqual((await answer()).saveState, { worker, seq: written.saveSeq, rev: 3, failed: false })
  await deactivate()
  await activate(p.worker.host.orca as never)
  const next = (await answer()).saveState!
  assert.deepEqual(next, { worker: next.worker, seq: 0, rev: 3, failed: false })
  assert.notEqual(next.worker, worker)
})

test('a worker that started again with the clock set back is believed, and the one before it is not', async (t) => {
  const p = await editedOnFullDisk(t)
  await p.makeGroup('하나')
  await p.saveDue()
  const failure = p.posts().findLast((payload) => payload.saveFailed === 1)
  p.disk.full = false
  await deactivate()
  await clock.advance(MINUTE)
  const earlier = (seq: number) => Math.max(0, seq - 365 * 24 * 60 * MINUTE)
  const { request } = p.worker.host
  const { post } = p.worker.host.orca.panels
  p.worker.host.orca.panels.post = (event, payload) => {
    const { saveSeq } = payload as { saveSeq?: number }
    post(event, saveSeq === undefined ? payload : { ...(payload as object), saveSeq: earlier(saveSeq) })
  }
  p.worker.host.request = async (name, input) => {
    const answer = await request(name, input)
    const { saveState } = (answer ?? {}) as Partial<LayoutAnswer>
    return saveState === undefined ? answer : { ...(answer as Layout), saveState: { ...saveState, seq: earlier(saveState.seq) } }
  }
  await p.startAgain()
  assert.deepEqual(p.told(), [1, 'connected', false, ''])
  p.disk.full = true
  p.root.byRole('tab')[1].click()
  await p.makeGroup('둘')
  await p.saveDue()
  assert.deepEqual([...p.told(), p.written()], [2, 'connected', true, NOT_SAVED, 1])
  p.disk.full = false
  await p.makeGroup('셋')
  await p.saveDue()
  assert.deepEqual([...p.told(), p.written()], [3, 'connected', false, '', 3])
  await p.deliver(failure)
  await clock.advance(MINUTE)
  assert.deepEqual(p.told(), [3, 'connected', false, ''])
})

test('a worker that started again behind the panel is asked when its failed write is the first that is heard of it', async (t) => {
  const p = await editedOnFullDisk(t)
  p.disk.full = false
  await p.makeGroup('하나')
  await p.saveDue()
  await deactivate()
  await activate(p.worker.host.orca as never)
  p.disk.full = true
  const { post } = p.worker.host.orca.panels
  p.worker.host.orca.panels.post = (event, payload) => {
    if (event !== 'layout.changed' || (payload as { saveFailed?: number }).saveFailed !== undefined) post(event, payload)
  }
  await p.worker.host.request('layout.apply', { baseRev: 1, op: { kind: 'groupCreate', name: '다른 패널' } })
  await p.saveDue()
  assert.deepEqual([...p.told(), p.written()], [2, 'connected', true, NOT_SAVED, 1])
})

for (const [how, opened] of [['the panel just opened', false], ['the panel knew that worker', true]] as const) {
  test(`an answer of a worker that is gone, that comes after the next one told of a failed write, is asked for again: ${how}`, async (t) => {
    const saveDue = layoutTimers(t)
    const worker = await startWorker({ demoData: true })
    const disk = breakDisk(worker.host)
    disk.full = false
    const { request } = worker.host
    const answering = Promise.withResolvers<void>()
    let holdNext = !opened
    worker.host.request = async (name, input) => {
      const answer = await request(name, input)
      if (name === 'layout.get' && holdNext) {
        holdNext = false
        await answering.promise
      }
      return answer
    }
    const p = await openPanel(worker)
    if (opened) {
      holdNext = true
      for (const listener of worker.listeners) listener('layout.changed', { rev: 0 })
      await clock.advance(0)
    }
    await deactivate()
    await activate(worker.host.orca as never)
    disk.full = true
    const { post } = worker.host.orca.panels
    worker.host.orca.panels.post = (event, payload) => {
      if (event !== 'layout.changed' || (payload as { saveFailed?: number }).saveFailed !== undefined) post(event, payload)
    }
    await request('layout.apply', { baseRev: 0, op: { kind: 'groupCreate', name: '다른 패널' } })
    await saveDue()
    answering.resolve()
    await clock.advance(0)
    assert.deepEqual([p.panel.state().layout!.rev, p.panel.state().connection, p.panel.state().saveFailed, status(p.root)], [1, 'connected', true, NOT_SAVED])
  })
}

test('a reset just before the worker starts again can still be restored', async () => {
  const worker = await startWorker({ demoData: true })
  const p = await openEditing(worker)
  await p.makeGroup('운영')
  const before = p.layout()
  await p.press('자동 추론으로 초기화', '초기화')
  const stopping = deactivate()
  await clock.advance(MINUTE)
  await stopping
  await activate(worker.host.orca as never)
  await clock.advance(MINUTE)
  await p.press('되돌리기')
  assert.deepEqual(p.layout(), before)
})

for (const demoData of [true, false]) {
  test(`#17 AC-4: a new staleNeedsYouMinutes shows at once, on ${demoData ? 'demo data' : 'real reads'}: which decisions are stale, and the rule`, async () => {
    const p = await openOnWorker({ demoData })
    await clock.advance(30 * SECOND)
    const stale = () => p.root.byClass('decision-stale').filter((b) => b.shown()).map((b) => b.getAttribute('title')!.match(/\d+분/)![0])
    const inZone = () => p.root.byClass('zone-signals')[0]!.byClass('row').map((row) => row.getAttribute('title')!).filter((title) => title.includes('답이 필요한'))
    assert.deepEqual([stale(), inZone().length], [['30분'], 1])
    const reads = p.reader.calls.length
    p.host.changeSettings({ staleNeedsYouMinutes: 14 })
    await clock.advance(0)
    await clock.advance(0)
    assert.deepEqual(stale(), ['14분', '14분'])
    assert.equal(inZone().length, 2)
    for (const title of inZone()) assert.match(title, /^추정 기준: .*14분보다/)
    p.host.changeSettings({ staleNeedsYouMinutes: 15 })
    await clock.advance(0)
    await clock.advance(0)
    assert.equal(stale()[0], '15분')
    p.host.changeSettings({ staleNeedsYouMinutes: 1440 })
    await clock.advance(0)
    await clock.advance(0)
    assert.deepEqual([stale(), inZone()], [[], []])
    assert.equal(p.reader.calls.length, reads)
    assert.deepEqual(p.failures, [])
  })
}

test('#19 AC-3: turning correlateItems on in the settings shows the chips at once, and off takes them away; no number moves', async () => {
  const linked = structuredClone(hub)
  for (const [command, reply] of Object.entries(linked.responses)) {
    if (!command.startsWith('bot item list ')) continue
    const { items } = (reply as { result: { items: { number: number; title: string; links: unknown[] }[] } }).result
    for (const item of items) {
      if (item.number === 2) item.title += ' #1'
      if (item.number === 3 || item.number === 4) item.links = [{ kind: 'pr', ref: 'https://example.test/pull/1', state: 'open', title: null, active: true }]
    }
  }
  const p = await startWorker({ demoData: true }, linked).then(async (worker) => ({ ...worker, ...(await openPanel(worker)) }))
  const chips = () => p.root.byClass('related-chip').filter((c) => c.shown()).map((c) => [c.getAttribute('data-confidence'), c.visibleText()])
  const numbers = () => [...p.root.byClass('score-count'), ...p.root.byClass('badge')].map((el) => el.visibleText())
  const before = numbers()
  assert.deepEqual(chips(), [])
  const set = async (correlateItems: boolean) => {
    p.host.changeSettings({ correlateItems })
    await clock.advance(0)
    await clock.advance(0)
  }
  await set(true)
  const shown = chips()
  assert.deepEqual([shown.map(([confidence]) => confidence).sort(), numbers()], [['high', 'high', 'low', 'low'], before])
  assert.ok(shown.every(([confidence, text]) => /^#\d+ bot-\w · |^#\d+ hub · /.test(text!) && text!.endsWith(confidence === 'high' ? ' · 높음' : ' · 낮음')), JSON.stringify(shown))
  await set(false)
  assert.deepEqual([chips(), numbers()], [[], before])
  assert.deepEqual(p.failures, [])
})
