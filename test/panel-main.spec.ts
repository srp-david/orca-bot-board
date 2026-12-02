// The whole panel over a fake frame API, clock, animation frames and document
// (docs/design.md 8.5, 9, 11, 14; ADR 0001 F3~F7).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import { applyEdit, type Layout, type LayoutOp } from '../src/board/layout.ts'
import { bootPanel, type PanelEnv } from '../src/panel/main.ts'
import { editContextOf } from '../src/panel/views/board-model.ts'
import type { Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { FakeDocument, asDocument } from './panel-fakes.ts'
import { SECOND, createFakeClock } from './schedule-fakes.ts'
import { expectedPath } from './snapshot-fixtures.ts'

const hub = JSON.parse(readFileSync(expectedPath('hub'), 'utf8')) as Snapshot
const LAYOUT = { schema: 1, rev: 3, updatedAt: 0, mode: 'auto', locked: true, groups: [], bots: {} }
const UI = { schema: 1, tab: 'decisions', boardView: 'graph', collapsed: [], showSecondaryEdges: true }

const refused = (code: string) => Object.assign(new Error(code), { code })

type Answer = (input: unknown) => unknown

type Options = {
  snapshot?: Snapshot
  ui?: unknown
  settings?: Record<string, unknown>
  locale?: string
  answers?: Record<string, Answer>
  settingsFailures?: number
  storageGet?: () => Promise<unknown>
}

const opened: { dispose(): void }[] = []
afterEach(() => {
  for (const panel of opened.splice(0)) panel.dispose()
  setLanguage('ko')
})

async function open(options: Options = {}) {
  const clock = createFakeClock(hub.builtAt)
  const document = new FakeDocument()
  const requests: { name: string; args: unknown[]; at: number }[] = []
  const storageSets: unknown[] = []
  const pluginListeners = new Map<string, Set<(payload: unknown) => void>>()
  const settingsListeners = new Set<(change: { key: string }) => void>()
  let settings: Record<string, unknown> = { language: 'ko', animations: 'system', visibleSeconds: 20, ...options.settings }
  let settingsFailures = options.settingsFailures ?? 0
  let drawing = true
  let waitingFrame: (() => void) | null = null

  const worker: { snapshot: Snapshot; down: string | null; answers: Record<string, Answer> } = {
    snapshot: options.snapshot ?? hub,
    down: null,
    answers: {
      'presence.report': () => ({ tier: 'visible' }),
      'snapshot.get': (input) => {
        const { haveRev } = (input ?? {}) as { haveRev?: number }
        const { snapshot } = worker
        return haveRev === snapshot.rev ? { rev: snapshot.rev, unchanged: true } : { rev: snapshot.rev, snapshot }
      },
      'layout.get': () => LAYOUT,
      'refresh.now': () => ({ started: true }),
      ...options.answers,
    },
  }

  const storage = {
    async get() {
      return options.storageGet ? await options.storageGet() : (options.ui ?? null)
    },
    async set(_key: string, value: unknown) {
      storageSets.push(value)
    },
  }

  const orca = {
    locale: options.locale ?? 'en-US',
    plugin: {
      async request(name: string, ...args: unknown[]) {
        requests.push({ name, args, at: clock.now() - hub.builtAt })
        if (worker.down !== null) throw refused(worker.down)
        const answer = worker.answers[name]
        if (!answer) throw refused('unknown_method')
        return await answer(args[0])
      },
      on(event: string, handler: (payload: unknown) => void) {
        const set = pluginListeners.get(event) ?? new Set()
        set.add(handler)
        pluginListeners.set(event, set)
        return { dispose: () => void set.delete(handler) }
      },
    },
    storage,
    settings: {
      async get() {
        if (settingsFailures-- > 0) throw refused('action_failed')
        return { ...settings }
      },
      onDidChange(listener: (change: { key: string }) => void) {
        settingsListeners.add(listener)
        return { dispose: () => void settingsListeners.delete(listener) }
      },
    },
  }

  const env = {
    orca,
    document: asDocument(document),
    panelId: 'panel-test-1',
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    requestAnimationFrame(cb: () => void) {
      if (drawing) clock.setTimeout(cb, 0)
      else waitingFrame = cb
    },
  } as unknown as PanelEnv

  const panel = bootPanel(env)
  opened.push(panel)
  await clock.advance(0)
  const root = document.body
  return {
    clock, document, worker, requests, storageSets, panel, root, storage, orca,
    named: (name: string) => requests.filter((r) => r.name === name),
    post: async (event: string, payload: unknown) => {
      for (const listener of pluginListeners.get(event) ?? []) listener(payload)
      await clock.advance(0)
    },
    changeSettings: async (patch: Record<string, unknown>) => {
      settings = { ...settings, ...patch }
      for (const key of Object.keys(patch)) for (const listener of settingsListeners) listener({ key })
      await clock.advance(0)
    },
    stopDrawing: () => {
      drawing = false
    },
    draw: async () => {
      drawing = true
      waitingFrame?.()
      waitingFrame = null
      await clock.advance(0)
    },
    listeners: () => settingsListeners.size + [...pluginListeners.values()].reduce((n, set) => n + set.size, 0),
    notice: () => root.byRole('status')[0].textContent,
    updated: () => root.byClass('updated')[0].textContent,
    shownPanel: () => {
      const shown = root.byRole('tabpanel').filter((p) => p.shown())
      assert.equal(shown.length, 1, 'one tab panel at a time')
      return shown[0]
    },
  }
}

test('the demo snapshot is drawn: scoreboard, three tabs, refresh, update time, a quiet header', async () => {
  const p = await open()
  assert.equal(p.root.byClass('score-needsYou')[0].accessibleName(), '결정 대기 4건')
  assert.deepEqual(p.root.byRole('tab').map((tab) => tab.accessibleName()), ['결정 대기 4건', '봇 보드', '최근 흐름'])
  assert.ok(p.root.onlyButton('새로고침'))
  assert.equal(p.updated(), '지금')
  assert.equal(p.notice(), '')
})

test('the update time counts on while the panel is drawn', async () => {
  const p = await open()
  await p.clock.advance(12 * SECOND)
  assert.equal(p.updated(), '12초 전')
})

test('each tab shows its own panel, named by its tab, and is remembered', async () => {
  const p = await open()
  const [decisions, board, flows] = p.root.byRole('tab')
  for (const tab of [flows, board, decisions]) {
    tab.click()
    await p.clock.advance(0)
    assert.equal(p.shownPanel().getAttribute('aria-labelledby'), tab.id)
    assert.equal(p.shownPanel().id, tab.getAttribute('aria-controls'))
  }
  assert.deepEqual(p.storageSets, [{ ...UI, tab: 'flows' }, { ...UI, tab: 'board' }, UI])
})

test('the stored tab is opened again, and nothing is written for it', async () => {
  const p = await open({ ui: { ...UI, tab: 'flows' } })
  assert.equal(p.shownPanel().id, 'panel-flows')
  assert.deepEqual(p.storageSets, [])
})

test('a ui.v1 of a newer schema is not overwritten by using the panel', async () => {
  const p = await open({ ui: { ...UI, schema: 2, tab: 'flows' } })
  assert.equal(p.shownPanel().id, 'panel-decisions')
  p.root.byRole('tab')[1].click()
  await p.clock.advance(0)
  assert.equal(p.shownPanel().id, 'panel-board')
  assert.deepEqual(p.storageSets, [])
})

test('a ui.v1 that cannot be saved leaves the header quiet and the tab chosen', async () => {
  const p = await open()
  p.storage.set = async () => {
    throw refused('too_large')
  }
  p.root.byRole('tab')[2].click()
  await p.clock.advance(60 * SECOND)
  assert.equal(p.shownPanel().id, 'panel-flows')
  assert.equal(p.notice(), '')
})

test('a ui.v1 read again after a failed read keeps what the person did not choose', async () => {
  const saved = { schema: 1, tab: 'decisions', boardView: 'list', collapsed: ['g'], showSecondaryEdges: false }
  let reads = 0
  const p = await open({
    storageGet: async () => {
      if (++reads === 1) throw refused('unavailable')
      return saved
    },
  })
  p.root.byRole('tab')[1].click()
  await p.clock.advance(0)
  const merged = { schema: 1, tab: 'board', boardView: 'list', collapsed: ['g'], showSecondaryEdges: false }
  assert.deepEqual(p.storageSets.at(-1), merged)
  assert.deepEqual(p.panel.state().ui, merged)
  assert.equal(p.shownPanel().id, 'panel-board')
})

test('the last tab chosen while ui.v1 is being read wins, also when it is the default one', async () => {
  let answer: (value: unknown) => void = () => undefined
  const p = await open({ storageGet: () => new Promise((resolve) => (answer = resolve)) })
  const [decisions, board] = p.root.byRole('tab')
  board.click()
  decisions.click()
  await p.clock.advance(0)
  answer({ ...UI, tab: 'flows', collapsed: ['g'] })
  await p.clock.advance(0)
  assert.equal(p.shownPanel().id, 'panel-decisions')
  assert.deepEqual(p.storageSets.at(-1), { ...UI, collapsed: ['g'] })
})

test('choosing the tab already shown counts as a choice, while ui.v1 is being read and after that failed', async () => {
  let answer: (value: unknown) => void = () => undefined
  const p = await open({ storageGet: () => new Promise((resolve) => (answer = resolve)) })
  p.root.byRole('tab')[0].click()
  answer({ ...UI, tab: 'flows' })
  await p.clock.advance(0)
  assert.equal(p.shownPanel().id, 'panel-decisions')

  let reads = 0
  const q = await open({
    storageGet: async () => {
      if (++reads === 1) throw refused('unavailable')
      return { ...UI, tab: 'flows' }
    },
  })
  q.root.byRole('tab')[0].click()
  await q.clock.advance(0)
  assert.equal(q.shownPanel().id, 'panel-decisions')
  assert.deepEqual(q.storageSets, [UI])
})

test('a ui.v1 of a newer schema found on the second read is not overwritten either', async () => {
  let reads = 0
  const p = await open({
    storageGet: async () => {
      if (++reads === 1) throw refused('unavailable')
      return { ...UI, schema: 2, tab: 'flows' }
    },
  })
  for (const tab of [1, 2]) {
    p.root.byRole('tab')[tab].click()
    await p.clock.advance(0)
  }
  assert.equal(p.shownPanel().id, 'panel-flows')
  assert.deepEqual(p.storageSets, [])
})

test('the panels sum up what the snapshot has, or say there is nothing', async () => {
  const p = await open()
  assert.match(p.shownPanel().visibleText(), /4건/)
  p.worker.snapshot = {
    ...hub, rev: 2, bots: [], items: [], flows: [], score: { ...hub.score, needsYou: 0 },
  }
  await p.post('snapshot.changed', { rev: 2 })
  assert.match(p.shownPanel().visibleText(), /답이 필요한 항목이 없습니다/)
  p.root.byRole('tab')[2].click()
  assert.match(p.shownPanel().visibleText(), /오간 메일이 없습니다/)
})

test('a scoreboard number opens the board list with its filter as a chip, which can be cleared', async () => {
  const p = await open()
  const chips = () => p.root.byClass('filter-chip').filter((c) => c.shown()).map((c) => c.visibleText())
  for (const [name, chip] of [
    ['실행 중 2건', '실행 중'], ['claude 실행 중 1건', 'claude 실행 중'], ['막힘 1건 (추정)', '막힘'], ['실패 2건 (추정)', '실패'],
  ]) {
    p.root.onlyButton(name).click()
    assert.equal(p.shownPanel().id, 'panel-board')
    assert.match(p.shownPanel().visibleText(), /상태 목록/)
    assert.deepEqual(chips(), [chip])
  }
  p.root.onlyButton('거르기 지우기').click()
  assert.deepEqual(chips(), [])
  assert.equal(p.document.activeElement, p.shownPanel(), 'focus is not left on the button that went away')
  p.root.onlyButton('막힘 1건 (추정)').click()
  p.root.byClass('score-needsYou')[0].click()
  assert.equal(p.shownPanel().id, 'panel-decisions')
  p.root.byRole('tab')[1].click()
  assert.deepEqual(chips(), [], 'going to the decisions drops the filter')
})

test('at the start it gets the snapshot and the layout, and never holds a request', async () => {
  const p = await open()
  assert.deepEqual(p.named('snapshot.get').map((r) => r.args), [[{}]])
  assert.deepEqual(p.named('layout.get').map((r) => r.args), [[]])
  assert.deepEqual(p.panel.state().layout, LAYOUT)
  await p.clock.advance(120 * SECOND)
  const known = ['snapshot.get', 'layout.get', 'presence.report']
  assert.deepEqual(p.requests.filter((r) => !known.includes(r.name)), [])
})

test('snapshot.changed gets what is new since the rev it has', async () => {
  const p = await open()
  p.worker.snapshot = { ...hub, rev: 7, score: { ...hub.score, needsYou: 9 } }
  await p.post('snapshot.changed', { rev: 7 })
  assert.deepEqual(p.named('snapshot.get').at(-1)?.args, [{ haveRev: hub.rev }])
  assert.ok(p.root.byClass('score-needsYou')[0].accessibleName().includes('9'))
  await p.post('snapshot.changed', { rev: 7 })
  assert.deepEqual(p.named('snapshot.get').at(-1)?.args, [{ haveRev: 7 }])
  assert.ok(p.root.byClass('score-needsYou')[0].accessibleName().includes('9'), 'unchanged keeps the snapshot')
})

test('a burst of snapshot.changed is answered with one more read after the one going on, and the last wins', async () => {
  const answers: (() => void)[] = []
  const p = await open()
  p.worker.answers['snapshot.get'] = () => {
    const { snapshot } = p.worker
    return new Promise((resolve) => answers.push(() => resolve({ rev: snapshot.rev, snapshot })))
  }
  const before = p.named('snapshot.get').length
  for (const rev of [2, 3, 4]) {
    p.worker.snapshot = { ...hub, rev }
    await p.post('snapshot.changed', { rev })
  }
  answers.shift()?.()
  await p.clock.advance(0)
  answers.shift()?.()
  await p.clock.advance(0)
  assert.equal(p.named('snapshot.get').length - before, 2)
  assert.equal(p.panel.state().snapshot?.rev, 4)
})

test('layout.changed gets the layout again, without input', async () => {
  const p = await open()
  p.worker.answers['layout.get'] = () => ({ ...LAYOUT, rev: 4 })
  await p.post('layout.changed', { rev: 4 })
  assert.deepEqual(p.named('layout.get').map((r) => r.args), [[], []])
  assert.equal(p.panel.state().layout?.rev, 4)
})

test('refresh.progress only moves the progress shown: nothing is read again for it', async () => {
  const p = await open()
  const before = p.requests.length
  await p.post('refresh.progress', { done: 2, total: 9 })
  assert.equal(p.updated(), '읽는 중 2/9')
  await p.post('refresh.progress', { done: 9, total: 9 })
  assert.equal(p.updated(), '지금')
  await p.post('refresh.progress', 'broken')
  assert.equal(p.updated(), '지금')
  assert.equal(p.requests.length, before)
})

test('the refresh button asks the worker to read, and a refusal is told', async () => {
  const p = await open()
  p.root.onlyButton('새로고침').click()
  await p.clock.advance(0)
  assert.equal(p.named('refresh.now').length, 1)
  assert.equal(p.updated(), '지금')
  p.worker.answers['refresh.now'] = () => ({ started: false, retryAfterMs: 20_000 })
  p.root.onlyButton('새로고침').click()
  await p.clock.advance(0)
  assert.equal(p.updated(), '방금 읽었습니다')
  await p.clock.advance(4 * SECOND)
  assert.equal(p.updated(), '4초 전')
})

test('presence: reported when it opens and every 15 seconds, with the panel id', async () => {
  const p = await open()
  await p.clock.advance(46 * SECOND)
  const reports = p.named('presence.report')
  assert.deepEqual(reports.map((r) => r.at / SECOND), [0, 15, 30, 45])
  for (const r of reports) assert.deepEqual(r.args, [{ panelId: 'panel-test-1' }])
})

test('presence: nothing is reported while the panel is not drawn, and at once when it is again', async () => {
  const p = await open()
  await p.clock.advance(5 * SECOND)
  p.stopDrawing()
  await p.clock.advance(600 * SECOND)
  assert.equal(p.named('presence.report').length, 1)
  await p.draw()
  assert.equal(p.named('presence.report').length, 2)
  await p.clock.advance(15 * SECOND)
  assert.equal(p.named('presence.report').length, 3)
})

const connectTimes = (p: Awaited<ReturnType<typeof open>>) => p.named('layout.get').map((r) => r.at / SECOND)

test('a worker that cannot be reached: waiting is shown, tried again after 5, 10, 20, then every 30 seconds', async () => {
  const down = () => {
    throw refused('unavailable')
  }
  const p = await open({ answers: { 'snapshot.get': down, 'layout.get': down } })
  assert.equal(p.notice(), '연결을 기다리는 중')
  await p.clock.advance(130 * SECOND)
  assert.deepEqual(connectTimes(p), [0, 5, 15, 35, 65, 95, 125])
  assert.equal(p.notice(), '연결을 기다리는 중')
})

test('connected again: the line goes away, everything is read afresh, and the next wait starts at 5 seconds', async () => {
  const p = await open()
  p.worker.down = 'unavailable'
  await p.post('snapshot.changed', { rev: 2 })
  assert.equal(p.notice(), '연결을 기다리는 중')
  assert.ok(p.root.byClass('score-needsYou')[0].accessibleName().includes('4'), 'what was read stays on the screen')
  await p.clock.advance(16 * SECOND)
  p.worker.down = null
  p.worker.snapshot = { ...hub, score: { ...hub.score, needsYou: 8 } }
  await p.clock.advance(20 * SECOND)
  assert.equal(p.notice(), '')
  assert.deepEqual(p.named('snapshot.get').at(-1)?.args, [{}], 'a restarted worker counts revs from 1 again')
  assert.ok(p.root.byClass('score-needsYou')[0].accessibleName().includes('8'))

  const tries = connectTimes(p).length
  p.worker.down = 'timeout'
  await p.post('layout.changed', { rev: 9 })
  const failedAt = (p.clock.now() - hub.builtAt) / SECOND
  await p.clock.advance(5 * SECOND)
  assert.equal(connectTimes(p).length, tries + 2)
  assert.equal(connectTimes(p).at(-1), failedAt + 5)
})

test('a heartbeat or a refresh that cannot reach the worker shows waiting too', async () => {
  const p = await open()
  p.worker.down = 'unavailable'
  await p.clock.advance(15 * SECOND)
  assert.equal(p.notice(), '연결을 기다리는 중')

  const q = await open()
  q.worker.down = 'unavailable'
  q.root.onlyButton('새로고침').click()
  await q.clock.advance(0)
  assert.equal(q.notice(), '연결을 기다리는 중')
})

test('while waiting, hearing from the worker or pressing refresh tries at once', async () => {
  for (const nudge of ['post', 'refresh'] as const) {
    const p = await open()
    p.worker.down = 'unavailable'
    await p.post('snapshot.changed', { rev: 2 })
    assert.equal(p.notice(), '연결을 기다리는 중')
    p.worker.down = null
    if (nudge === 'post') await p.post('snapshot.changed', { rev: 2 })
    else {
      p.root.onlyButton('새로고침').click()
      await p.clock.advance(0)
    }
    assert.equal(p.notice(), '', nudge)
  }
})

test('an answer that is not a snapshot counts as no answer', async () => {
  const p = await open({ answers: { 'snapshot.get': () => null } })
  assert.equal(p.notice(), '연결을 기다리는 중')
})

test('a layout the worker fails to read is asked for again without saying the worker is gone', async () => {
  const p = await open({ answers: { 'layout.get': () => { throw refused('action_failed') } } })
  assert.equal(p.notice(), '')
  p.worker.answers['layout.get'] = () => LAYOUT
  await p.clock.advance(5 * SECOND)
  assert.deepEqual(p.panel.state().layout, LAYOUT)
})

test('a source failing for more than twice the expected period gets a line, and recovering clears it', async () => {
  const sources = hub.sources.map((s) => (s.source === 'inbox' ? { ...s, ok: false, error: { code: 'timeout', message: '' } } : s))
  const p = await open({ snapshot: { ...hub, sources } })
  await p.clock.advance(40 * SECOND)
  assert.equal(p.notice(), '')
  await p.clock.advance(1 * SECOND)
  assert.equal(p.notice(), '메일을 41초째 못 읽음')
  p.worker.snapshot = { ...hub, rev: 2 }
  await p.post('snapshot.changed', { rev: 2 })
  assert.equal(p.notice(), '')
})

test('a layout edit that could not be saved is told through the panel and taken back', async () => {
  const p = await open()
  p.panel.dispatch({ type: 'save.changed', failed: true })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  p.panel.dispatch({ type: 'save.changed', failed: false })
  assert.equal(p.notice(), '')
})

test('language: every text changes at once, without opening the panel again', async () => {
  const p = await open({ snapshot: { ...hub, agents: hub.agents.map((a) => ({ ...a, title: 'title' })) } })
  p.root.onlyButton('막힘 1건 (추정)').click()
  await p.clock.advance(12 * SECOND)
  await p.changeSettings({ language: 'en' })
  assert.equal(p.document.documentElement.getAttribute('lang'), 'en')
  assert.doesNotMatch(p.root.visibleText(), /[가-힣]/)
  const labels = p.root.all((el) => el.getAttribute('aria-label') !== null).map((el) => el.getAttribute('aria-label'))
  assert.doesNotMatch(labels.join(' '), /[가-힣]/)
  assert.equal(p.updated(), '12 seconds ago')
  assert.equal(p.root.byRole('tab')[2].accessibleName(), 'Recent flows')
  p.worker.down = 'unavailable'
  await p.post('snapshot.changed', { rev: 2 })
  assert.equal(p.notice(), 'Waiting for the connection')
  await p.changeSettings({ language: 'ko' })
  assert.equal(p.notice(), '연결을 기다리는 중')
  assert.equal(p.document.documentElement.getAttribute('lang'), 'ko')
})

test('language auto follows Orca: ko tags are Korean, every other one English', async () => {
  for (const [locale, lang] of [['ko', 'ko'], ['ko-KR', 'ko'], ['KO-kr', 'ko'], ['en-US', 'en'], ['ja', 'en'], ['kok-IN', 'en']]) {
    const p = await open({ settings: { language: 'auto' }, locale })
    assert.equal(p.document.documentElement.getAttribute('lang'), lang, locale)
  }
})

test('animations: the setting is on <html> at the start and as soon as it changes', async () => {
  const p = await open()
  const onHtml = () => p.document.documentElement.getAttribute('data-animations')
  assert.equal(onHtml(), 'system')
  await p.changeSettings({ animations: 'off' })
  assert.equal(onHtml(), 'off')
  await p.changeSettings({ animations: 'system' })
  assert.equal(onHtml(), 'system')
})

test('settings out of their range are the defaults', async () => {
  const p = await open({ settings: { language: 'fr', animations: 3, visibleSeconds: 5 } })
  assert.deepEqual(p.panel.state().settings, { language: 'ko', animations: 'system', visibleSeconds: 20 })
})

test('an older settings read that comes back late is not used', async () => {
  const p = await open()
  const answers: ((values: Record<string, unknown>) => void)[] = []
  p.orca.settings.get = () => new Promise((resolve) => answers.push(resolve as never))
  await p.changeSettings({ language: 'ko' })
  await p.changeSettings({ language: 'en' })
  answers[1]({ language: 'en' })
  await p.clock.advance(0)
  answers[0]({ language: 'ko' })
  await p.clock.advance(0)
  assert.equal(p.document.documentElement.getAttribute('lang'), 'en')
})

test('settings that cannot be read at the start are asked for again', async () => {
  const p = await open({ settings: { language: 'en' }, settingsFailures: 1 })
  assert.equal(p.document.documentElement.getAttribute('lang'), 'ko')
  assert.equal(p.notice(), '')
  await p.clock.advance(5 * SECOND)
  assert.equal(p.document.documentElement.getAttribute('lang'), 'en')
})

test('dispose leaves no timer, no listener and no request behind', async () => {
  const p = await open()
  p.worker.down = 'unavailable'
  await p.post('snapshot.changed', { rev: 2 })
  p.panel.dispose()
  const before = p.requests.length
  await p.clock.advance(120 * SECOND)
  assert.equal(p.listeners(), 0)
  assert.equal(p.clock.pending(), 0)
  assert.equal(p.requests.length, before)
})

test('closing while a request is going on starts no retry when it fails', async () => {
  let fail: (error: Error) => void = () => undefined
  const p = await open({ answers: { 'snapshot.get': () => new Promise((_resolve, reject) => (fail = reject)) } })
  p.panel.dispose()
  fail(refused('unavailable'))
  await p.clock.advance(0)
  assert.equal(p.clock.pending(), 0)
})

test('a refresh the worker was lost in the middle of does not stay on the screen', async () => {
  const p = await open()
  await p.post('refresh.progress', { done: 2, total: 9 })
  p.worker.down = 'unavailable'
  await p.post('snapshot.changed', { rev: 2 })
  assert.equal(p.updated(), '지금')
})

test('a change heard of while connecting again is not missed', async () => {
  const p = await open()
  p.worker.down = 'unavailable'
  await p.post('snapshot.changed', { rev: 2 })
  p.worker.down = null
  let answerLayout: (layout: unknown) => void = () => undefined
  p.worker.answers['layout.get'] = () => new Promise((resolve) => (answerLayout = resolve))
  await p.clock.advance(5 * SECOND)
  p.worker.snapshot = { ...hub, rev: 5 }
  await p.post('snapshot.changed', { rev: 5 })
  answerLayout(LAYOUT)
  await p.clock.advance(0)
  assert.equal(p.notice(), '')
  assert.equal(p.panel.state().snapshot?.rev, 5)
})

async function openConnecting(slow: 'snapshot.get' | 'layout.get', value: unknown) {
  let answer: (value: unknown) => void = () => undefined
  const p = await open({ answers: { [slow]: () => new Promise((resolve) => (answer = resolve)) } })
  return {
    ...p,
    finish: async () => {
      answer(value)
      await p.clock.advance(0)
    },
  }
}

for (const code of ['timeout', 'action_failed']) {
  test(`a snapshot change whose read fails (${code}) while the panel is connecting is read again later`, async () => {
    const p = await openConnecting('layout.get', LAYOUT)
    const get = p.worker.answers['snapshot.get']
    p.worker.snapshot = { ...hub, rev: 2, score: { ...hub.score, needsYou: 9 } }
    p.worker.answers['snapshot.get'] = () => {
      throw refused(code)
    }
    await p.post('snapshot.changed', { rev: 2 })
    p.worker.answers['snapshot.get'] = get
    p.worker.answers['layout.get'] = () => LAYOUT
    await p.finish()
    assert.equal(p.notice(), '')
    assert.equal(p.panel.state().connection, 'connected')
    assert.equal(p.named('snapshot.get').length, 2)
    assert.equal(p.panel.state().snapshot?.rev, 1)
    await p.clock.advance(5 * SECOND)
    assert.equal(p.named('snapshot.get').length, 3)
    assert.equal(p.panel.state().snapshot?.rev, 2)
    assert.equal(p.root.byClass('score-needsYou')[0].accessibleName(), '결정 대기 9건')
    await p.clock.advance(120 * SECOND)
    assert.equal(p.named('snapshot.get').length, 3, 'once it is read, nothing is tried again')
  })
}

test('a layout change whose read fails while the panel is connecting is read again later', async () => {
  for (const code of ['timeout', 'action_failed']) {
    const p = await openConnecting('snapshot.get', { rev: hub.rev, snapshot: hub })
    p.worker.answers['layout.get'] = () => {
      throw refused(code)
    }
    await p.post('layout.changed', { rev: 4 })
    p.worker.answers['layout.get'] = () => ({ ...LAYOUT, rev: 4 })
    p.worker.answers['snapshot.get'] = () => ({ rev: hub.rev, snapshot: hub })
    await p.finish()
    assert.equal(p.notice(), '')
    assert.equal(p.panel.state().layout?.rev, 3)
    await p.clock.advance(5 * SECOND)
    assert.equal(p.panel.state().layout?.rev, 4, code)
  }
})

test('a settings change whose read fails while the panel is connecting is read again later', async () => {
  const p = await openConnecting('layout.get', LAYOUT)
  const get = p.orca.settings.get
  p.orca.settings.get = async () => {
    throw refused('action_failed')
  }
  await p.changeSettings({ language: 'en' })
  p.orca.settings.get = get
  p.worker.answers['layout.get'] = () => LAYOUT
  await p.finish()
  await p.clock.advance(5 * SECOND)
  assert.equal(p.document.documentElement.getAttribute('lang'), 'en')
})

test('reads that fail while connecting again and again wait longer each time', async () => {
  let answerLayout: (layout: unknown) => void = () => undefined
  const p = await open({ answers: { 'layout.get': () => new Promise((resolve) => (answerLayout = resolve)) } })
  const get = p.worker.answers['snapshot.get']
  for (let round = 0; round < 3; round++) {
    p.worker.answers['snapshot.get'] = () => {
      throw refused('timeout')
    }
    await p.post('snapshot.changed', { rev: 2 })
    p.worker.answers['snapshot.get'] = get
    answerLayout(LAYOUT)
    await p.clock.advance([5, 10, 20][round] * SECOND)
  }
  assert.deepEqual(connectTimes(p), [0, 5, 15, 35])
})

async function openBoard(options: Options = {}) {
  const p = await open({ ui: { ...UI, tab: 'board' }, ...options })
  const press = (botId: string) =>
    p.shownPanel().byClass('bot-node').find((n) => n.shown() && n.getAttribute('data-bot-id') === botId)!.byClass('bot-main')[0].click()
  return { ...p, press, shownIds: () => p.shownPanel().byClass('bot-node').filter((n) => n.shown()).map((n) => n.getAttribute('data-bot-id')) }
}

test('the board shows the relation graph, and what is chosen there is remembered', async () => {
  const p = await openBoard()
  assert.equal(p.shownIds().length, hub.bots.length)
  p.root.onlyButton('보조선 보기').click()
  p.root.onlyButton('상태 목록').click()
  await p.clock.advance(0)
  assert.deepEqual(p.storageSets.at(-1), { ...UI, tab: 'board', boardView: 'list', showSecondaryEdges: false })
  assert.equal(p.shownIds().length, hub.bots.length)
})

test('the selected bot stays from view to view, over a new snapshot and over another tab', async () => {
  const p = await openBoard()
  p.press(hub.bots[2].id)
  p.root.onlyButton('상태 목록').click()
  p.worker.snapshot = { ...hub, rev: 9 }
  await p.post('snapshot.changed', { rev: 9 })
  p.root.byRole('tab')[2].click()
  p.root.byRole('tab')[1].click()
  p.root.onlyButton('관계 그래프').click()
  assert.equal(p.panel.state().selectedBotId, hub.bots[2].id)
  assert.equal(p.shownPanel().byClass('card-name').filter((c) => c.shown())[0].visibleText(), hub.bots[2].name)
})

test('the home button and an agent ask the worker to navigate, by id only', async () => {
  const p = await openBoard({ answers: { navigate: () => ({ how: 'workspace' }) } })
  p.root.onlyButton('hub 홈으로 이동').click()
  p.root.onlyButton('상태 목록').click()
  p.shownPanel().byClass('agent').filter((a) => a.shown())[0].click()
  await p.clock.advance(0)
  const [bot, agent] = p.named('navigate').map((r) => r.args)
  assert.deepEqual(bot, [{ target: { kind: 'bot', botId: hub.bots[0].id } }])
  assert.deepEqual(agent, [{ target: { kind: 'agent', key: hub.agents.find((a) => a.botId === hub.bots.find((b) => b.name === 'bot-b')!.id)!.key } }])
})

test('a move that is refused changes nothing; one that does not reach the worker is told', async () => {
  const p = await openBoard({ answers: { navigate: () => { throw refused('invalid_params') } } })
  p.root.onlyButton('hub 홈으로 이동').click()
  await p.clock.advance(0)
  assert.equal(p.notice(), '')
  p.worker.down = 'unavailable'
  p.root.onlyButton('hub 홈으로 이동').click()
  await p.clock.advance(0)
  assert.equal(p.notice(), '연결을 기다리는 중')
})

test('the board counts the time since the items were read while it is drawn', async () => {
  const p = await openBoard()
  await p.clock.advance(12 * SECOND)
  assert.match(p.shownPanel().byClass('bot-items-read').filter((n) => n.shown())[0].visibleText(), /항목 읽음 12초 전/)
})

test('the board is placed again when the panel is resized, until the panel is closed', async () => {
  const p = await openBoard()
  const left = () => p.shownPanel().byClass('bot-node').filter((n) => n.shown())[0].style.width
  const narrow = left()
  const layout = () => p.shownPanel().byClass('graph')[0].getAttribute('data-layout')
  assert.equal(layout(), 'narrow')
  p.document.width = 420
  p.document.resize()
  const wide = left()
  assert.notEqual(wide, narrow)
  assert.equal(layout(), 'wide')
  p.panel.dispose()
  p.document.width = 300
  p.document.resize()
  assert.equal(left(), wide)
})

test('#12: the flows tab shows the recent mail, and its time and summary count on while the panel is drawn', async () => {
  const p = await open({ ui: { ...UI, tab: 'flows' } })
  const text = () => p.shownPanel().visibleText()
  assert.match(text(), /^지난 1시간: 위임 5 · 질의 0 · 보고 3 · 완료 1 bot-c → hub 보고 통합 확인 진행 보고 체크리스트 질문을 올렸습니다\. 4분 전 .* 최근 9건 기준$/)
  await p.clock.advance(60 * SECOND)
  assert.match(text(), /bot-c → hub 보고 통합 확인 진행 보고 체크리스트 질문을 올렸습니다\. 5분 전/)
  await p.clock.advance(20 * 60 * SECOND)
  assert.match(text(), /^지난 1시간: 위임 4 · /)
})

test('#12 AC-3: the name of a bot in the flows asks the worker to navigate, by id only', async () => {
  const p = await open({ ui: { ...UI, tab: 'flows' }, answers: { navigate: () => ({ how: 'workspace' }) } })
  p.shownPanel().buttons('bot-c')[0].click()
  await p.clock.advance(0)
  assert.deepEqual(p.named('navigate').map((r) => r.args), [[{ target: { kind: 'bot', botId: hub.bots[3].id } }]])
  assert.equal(p.notice(), '')
})

test('#12 AC-2: an unfolded run stays unfolded over a new snapshot and over another tab', async () => {
  const [first] = hub.flows
  const again = (id: string) => ({ ...first, id, subject: id })
  const p = await open({ ui: { ...UI, tab: 'flows' }, snapshot: { ...hub, flows: [again('again'), ...hub.flows] } })
  const toggle = () => p.shownPanel().byClass('flow-run-toggle')[0]
  toggle().click()
  p.worker.snapshot = { ...hub, rev: 2, flows: [again('newest'), again('again'), ...hub.flows] }
  await p.post('snapshot.changed', { rev: 2 })
  p.root.byRole('tab')[1].click()
  p.root.byRole('tab')[2].click()
  assert.equal(toggle().getAttribute('aria-expanded'), 'true')
  assert.match(p.shownPanel().visibleText(), /bot-c → hub 보고 3건/)
  assert.equal(p.shownPanel().byClass('flow-mail').filter((m) => m.shown()).length, 11)
})

/** The panel with one unfolded run on the flows tab, `old` the oldest mail of it. */
async function openUnfolded() {
  const run = ['new', 'old'].map((id) => ({ ...hub.flows[0], id, subject: id }))
  const p = await open({ ui: { ...UI, tab: 'flows' }, snapshot: { ...hub, flows: run } })
  const goTo = (tab: 'board' | 'flows') => p.root.byRole('tab')[tab === 'board' ? 1 : 2].click()
  const receive = async (rev: number, flows: Snapshot['flows'], cut = false) => {
    p.worker.snapshot = { ...hub, rev, flows, truncated: { ...hub.truncated, flows: cut } }
    await p.post('snapshot.changed', { rev })
  }
  const shown = () => ({
    expanded: p.shownPanel().byClass('flow-run-toggle').map((n) => n.getAttribute('aria-expanded')),
    subjects: p.shownPanel().byClass('flow-subject').filter((n) => n.shown()).map((n) => n.textContent),
  })
  p.shownPanel().byClass('flow-run-toggle')[0].click()
  assert.deepEqual(shown(), { expanded: ['true'], subjects: ['new', 'old'] })
  return { ...p, run, goTo, receive, shown }
}

test('#12 AC-2: a run that went away and came back while another tab was shown is folded', async () => {
  const p = await openUnfolded()
  p.goTo('board')
  await p.receive(3, [], true)
  await p.receive(4, p.run)
  p.goTo('flows')
  assert.deepEqual(p.shown(), { expanded: ['false'], subjects: [] })
})

test('#12 AC-2: a run stays unfolded over another tab, time, and a snapshot that still has it', async () => {
  const p = await openUnfolded()
  p.goTo('board')
  await p.clock.advance(5 * SECOND)
  p.goTo('flows')
  assert.deepEqual(p.shown(), { expanded: ['true'], subjects: ['new', 'old'] })
  p.goTo('board')
  await p.receive(3, p.run)
  p.goTo('flows')
  assert.deepEqual(p.shown(), { expanded: ['true'], subjects: ['new', 'old'] })
})

test('#12 AC-2: a run newer mail joined while another tab was shown stays unfolded, the other runs folded', async () => {
  const p = await openUnfolded()
  const [mail] = p.run
  const back = ['b2', 'b1'].map((id) => ({ ...mail, id, subject: id, from: mail.to, to: mail.from }))
  p.goTo('board')
  await p.receive(3, [...back, { ...mail, id: 'newest', subject: 'newest' }, ...p.run])
  p.goTo('flows')
  assert.deepEqual(p.shown(), { expanded: ['false', 'true'], subjects: ['newest', 'new', 'old'] })
})

const HISTORY = { events: [{ id: 'e1', at: hub.builtAt, kind: 'made', actor: 'hub', text: 'made it' }], more: false }
const firstCard = (p: Awaited<ReturnType<typeof open>>) => p.root.byClass('decision-card')[0]!

test('#9: the decisions tab shows the decisions, and the other tabs are as they were', async () => {
  const p = await open()
  assert.equal(p.shownPanel().byClass('decision-card').length, 4)
  assert.doesNotMatch(p.shownPanel().visibleText(), /준비 중/)
  p.root.byRole('tab')[1].click()
  assert.equal(p.shownPanel().byClass('bot-node').filter((node) => node.shown()).length, hub.bots.length)
  assert.equal(p.shownPanel().byClass('decision-card').length, 0)
  p.root.byRole('tab')[2].click()
  assert.equal(p.shownPanel().byClass('flow-mail').length, hub.flows.length)
  assert.doesNotMatch(p.shownPanel().visibleText(), /준비 중/)
  assert.equal(p.shownPanel().byClass('decision-card').length, 0)
})

test('#9: how long a decision waits counts on while the panel is drawn', async () => {
  const p = await open()
  assert.match(firstCard(p).visibleText(), /45분째 기다림/)
  await p.clock.advance(60 * SECOND)
  assert.match(firstCard(p).visibleText(), /46분째 기다림/)
})

test('#9 AC-4: item.history is asked only by pressing, with the bot and the number, and its answer is drawn', async () => {
  const p = await open({ answers: { 'item.history': () => HISTORY } })
  await p.clock.advance(120 * SECOND)
  firstCard(p).onlyButton('전문 보기').click()
  await p.post('snapshot.changed', { rev: 2 })
  assert.deepEqual(p.named('item.history'), [])
  const [item] = hub.items
  firstCard(p).onlyButton('지난 대화 보기').click()
  await p.clock.advance(0)
  assert.deepEqual(p.named('item.history').map((r) => r.args), [[{ botId: item.botId, number: item.number }]])
  assert.match(firstCard(p).visibleText(), /made it/)
  for (let i = 0; i < 4; i++) firstCard(p).onlyButton('지난 대화 보기').click()
  await p.clock.advance(60 * SECOND)
  assert.equal(p.named('item.history').length, 1)
})

test('#9 AC-4: a read the worker could not do now is told on the card, not as a lost worker', async () => {
  let failing = true
  const p = await open({
    answers: {
      'item.history': () => {
        if (failing) throw refused('unavailable')
        return HISTORY
      },
    },
  })
  firstCard(p).onlyButton('지난 대화 보기').click()
  await p.clock.advance(0)
  assert.match(firstCard(p).visibleText(), /지난 대화를 읽지 못했습니다/)
  assert.equal(p.notice(), '')
  assert.equal(p.panel.state().connection, 'connected')
  failing = false
  firstCard(p).onlyButton('다시 시도').click()
  await p.clock.advance(0)
  assert.match(firstCard(p).visibleText(), /made it/)
})

test('#9: an answer that is no history is a failed read', async () => {
  const p = await open({ answers: { 'item.history': () => ({ events: 'x' }) } })
  firstCard(p).onlyButton('지난 대화 보기').click()
  await p.clock.advance(0)
  assert.match(firstCard(p).visibleText(), /지난 대화를 읽지 못했습니다/)
})

for (const code of ['unavailable', 'timeout']) {
  test(`#9: a worker lost (${code}) while past messages or a move is asked shows waiting, and is connected to again`, async () => {
    for (const name of ['지난 대화 보기', '봇으로 이동']) {
      const p = await open()
      p.worker.down = code
      firstCard(p).onlyButton(name).click()
      await p.clock.advance(0)
      assert.equal(p.notice(), '연결을 기다리는 중', name)
      p.worker.down = null
      await p.clock.advance(5 * SECOND)
      assert.equal(p.notice(), '', name)
    }
  })
}

test('#9 AC-6: going to a bot asks the worker for the bot by its id', async () => {
  const p = await open({ answers: { navigate: () => ({ how: 'workspace' }) } })
  firstCard(p).onlyButton('봇으로 이동').click()
  await p.clock.advance(0)
  assert.deepEqual(p.named('navigate').map((r) => r.args), [[{ target: { kind: 'bot', botId: hub.items[0].botId } }]])
  assert.equal(p.notice(), '')
  p.worker.answers.navigate = () => ({ how: 'none' })
  firstCard(p).onlyButton('봇으로 이동').click()
  await p.clock.advance(0)
  assert.match(firstCard(p).visibleText(), /이동할 곳을 찾지 못했습니다/)
})

test('#9 AC-6: what a card said goes away as the panel is drawn on', async () => {
  const p = await open()
  firstCard(p).onlyButton('항목 번호 복사').click()
  assert.deepEqual(p.document.copied, ['1'])
  assert.match(firstCard(p).visibleText(), /복사됨/)
  await p.clock.advance(4 * SECOND)
  assert.doesNotMatch(firstCard(p).visibleText(), /복사됨/)
})

const PICTURE = 'data:image/png;base64,AAAA'
const avatarOf = (p: Awaited<ReturnType<typeof open>>) => firstCard(p).byClass('avatar')[0]!
const withAvatars = (rev: number, keys: (string | null)[]): Snapshot => ({
  ...hub, rev, bots: hub.bots.map((b, i) => ({ ...b, avatarKey: keys[i] ?? null })),
})

test('#9 AC-6: the pictures of the bots with a decision are fetched once and drawn, and no other', async () => {
  const asked: unknown[] = []
  const p = await open({
    snapshot: withAvatars(1, ['mascot:A1', 'mascot:A2', null, 'mascot:A4', 'mascot:A5', 'mascot:A6']),
    answers: {
      'avatar.get': (input) => {
        const { keys } = input as { keys: string[] }
        asked.push(keys)
        return { avatars: Object.fromEntries(keys.map((key) => [key, key === 'mascot:A1' ? PICTURE : null])) }
      },
    },
  })
  assert.deepEqual(asked, [['mascot:A1', 'mascot:A2', 'mascot:A4']])
  assert.equal(avatarOf(p).all((el) => el.tagName === 'IMG')[0]!.src, PICTURE)
  await p.clock.advance(60 * SECOND)
  p.worker.snapshot = withAvatars(2, ['mascot:A1', 'mascot:A2', null, 'mascot:B4'])
  await p.post('snapshot.changed', { rev: 2 })
  assert.deepEqual(asked, [['mascot:A1', 'mascot:A2', 'mascot:A4'], ['mascot:B4']])
})

test('#9 AC-6: pictures that could not be fetched are not asked for until the next snapshot', async () => {
  const p = await open({ snapshot: withAvatars(1, ['mascot:A1']) })
  await p.clock.advance(60 * SECOND)
  assert.equal(p.named('avatar.get').length, 1)
  assert.equal(avatarOf(p).visibleText(), 'H')
  p.worker.answers['avatar.get'] = () => ({ avatars: { 'mascot:A1': PICTURE } })
  p.worker.snapshot = withAvatars(2, ['mascot:A1'])
  await p.post('snapshot.changed', { rev: 2 })
  assert.equal(avatarOf(p).all((el) => el.tagName === 'IMG')[0]!.src, PICTURE)
})

test('#9 AC-6: pictures of decisions are asked for only while the decisions are shown, and at once when they are again', async () => {
  const p = await open({
    snapshot: withAvatars(1, ['mascot:A1']),
    answers: { 'avatar.get': (input) => ({ avatars: Object.fromEntries((input as { keys: string[] }).keys.map((key) => [key, PICTURE])) }) },
  })
  const asked = () => p.named('avatar.get').map((r) => (r.args[0] as { keys: string[] }).keys)
  const [decisionsTab, ...others] = p.root.byRole('tab')
  assert.deepEqual(asked(), [['mascot:A1']])
  for (const [i, tab] of others.entries()) {
    tab.click()
    p.worker.snapshot = withAvatars(i + 2, ['mascot:B1'])
    await p.post('snapshot.changed', { rev: i + 2 })
    await p.clock.advance(60 * SECOND)
    assert.deepEqual(asked(), [['mascot:A1']], 'nothing for a tab that is not shown')
  }
  decisionsTab.click()
  await p.clock.advance(0)
  assert.deepEqual(asked(), [['mascot:A1'], ['mascot:B1']])
  assert.equal(avatarOf(p).all((el) => el.tagName === 'IMG')[0]!.src, PICTURE)
  decisionsTab.click()
  await p.clock.advance(60 * SECOND)
  assert.equal(asked().length, 2)
})

test('#9 AC-6: what an answer left out is not asked for after the decisions were left, but when they are shown again', async () => {
  const answers: ((answer: unknown) => void)[] = []
  const p = await open({
    snapshot: withAvatars(1, ['mascot:A1', 'mascot:A2']),
    answers: { 'avatar.get': () => new Promise((resolve) => answers.push(resolve)) },
  })
  const asked = () => p.named('avatar.get').map((r) => (r.args[0] as { keys: string[] }).keys)
  const [decisionsTab, boardTab] = p.root.byRole('tab')
  assert.deepEqual(asked(), [['mascot:A1', 'mascot:A2']])
  boardTab.click()
  answers[0]!({ avatars: { 'mascot:A1': PICTURE } })
  await p.clock.advance(60 * SECOND)
  assert.deepEqual(asked(), [['mascot:A1', 'mascot:A2']], 'nothing for a tab that is not shown')

  decisionsTab.click()
  await p.clock.advance(0)
  assert.deepEqual(asked(), [['mascot:A1', 'mascot:A2'], ['mascot:A2']])
})

test('#9: what an answer left out is not asked for after the panel was closed', async () => {
  let answerPictures: (answer: unknown) => void = () => undefined
  const p = await open({
    snapshot: withAvatars(1, ['mascot:A1', 'mascot:A2']),
    answers: { 'avatar.get': () => new Promise((resolve) => (answerPictures = resolve)) },
  })
  p.panel.dispose()
  answerPictures({ avatars: { 'mascot:A1': PICTURE } })
  await p.clock.advance(0)
  assert.equal(p.named('avatar.get').length, 1)
})

test('#9 AC-6: a stored tab other than the decisions asks for no picture of them', async () => {
  const p = await open({ ui: { ...UI, tab: 'board' }, snapshot: withAvatars(1, ['mascot:A1']) })
  p.worker.snapshot = withAvatars(2, ['mascot:B1'])
  await p.post('snapshot.changed', { rev: 2 })
  assert.equal(p.shownPanel().id, 'panel-board')
  assert.deepEqual(p.named('avatar.get'), [])
})

test('#9: pictures that come back after the panel was closed draw nothing', async () => {
  let answerPictures: (answer: unknown) => void = () => undefined
  const p = await open({
    snapshot: withAvatars(1, ['mascot:A1']),
    answers: { 'avatar.get': () => new Promise((resolve) => (answerPictures = resolve)) },
  })
  p.panel.dispose()
  answerPictures({ avatars: { 'mascot:A1': PICTURE } })
  await p.clock.advance(0)
  assert.equal(avatarOf(p).all((el) => el.tagName === 'IMG').length, 0)
  assert.equal(p.clock.pending(), 0)
})

const manual = (change: Partial<Layout> = {}): Layout => ({
  schema: 1, rev: 3, updatedAt: 0, mode: 'manual', locked: false, groups: [{ id: 'g-1', name: '운영', collapsed: false }],
  bots: Object.fromEntries(hub.bots.map((b, i) => [b.id, { parent: null, group: null, order: i, lastSeenAt: 0 }])),
  ...change,
})

async function openEditing() {
  let stored = manual()
  const worker = { refuse: null as string | null, hold: null as Promise<unknown> | null }
  const p = await openBoard({
    answers: {
      'layout.get': () => stored,
      'layout.apply': async (input) => {
        const { baseRev, op } = input as { baseRev: number; op: LayoutOp }
        await worker.hold
        if (worker.refuse !== null) {
          const code = worker.refuse
          worker.refuse = null
          throw refused(code)
        }
        if (baseRev !== stored.rev) throw refused('conflict')
        const res = applyEdit(stored, op, editContextOf(hub, 0))
        if (!res.ok) throw refused('invalid_params')
        stored = { ...res.layout, rev: stored.rev + 1 }
        return { layout: stored }
      },
    },
  })
  p.root.onlyButton('편집 🔒').click()
  const shown = (className: string) => p.root.byClass(className).filter((n) => n.shown())
  return {
    ...p, shown,
    editWorker: worker,
    setStored: (layout: Layout) => void (stored = layout),
    stored: () => stored,
    applied: () => p.named('layout.apply').map((r) => r.args),
    headings: () => shown('section-title').map((h) => h.visibleText()),
    makeGroup: async (name: string) => {
      p.root.onlyButton('그룹 +').click()
      shown('sheet-input')[0].value = name
      shown('edit-sheet')[0].onlyButton('만들기').click()
      await p.clock.advance(0)
    },
  }
}

test('a panel opens locked although the stored lock is open, and unlocking asks the worker nothing', async () => {
  const p = await openBoard({ answers: { 'layout.get': () => manual() } })
  assert.equal(p.panel.state().layout?.locked, false)
  assert.equal(p.panel.state().editing, false)
  p.root.onlyButton('편집 🔒').click()
  assert.equal(p.panel.state().editing, true)
  await p.clock.advance(0)
  assert.deepEqual(p.named('layout.apply'), [])
})

test('a drag asks the worker for nothing on the way and once at the drop, and is shown before the answer', async () => {
  const p = await openEditing()
  const [first, second] = p.shown('bot-node')
  const at = (node: typeof first) => ({
    pointerId: 1, pointerType: 'mouse', button: 0, clientX: 60, clientY: Number(node.style.top.replace('px', '')) + 30,
  })
  let answer: (value: unknown) => void = () => undefined
  p.editWorker.hold = new Promise((resolve) => (answer = resolve))
  const handle = second.byClass('edit-handle')[0]
  handle.fire('pointerdown', at(second))
  for (let i = 0; i < 10; i++) handle.fire('pointermove', at(first))
  await p.clock.advance(30 * SECOND)
  assert.deepEqual(p.applied(), [])
  handle.fire('pointerup', at(first))
  const [parentId, botId] = [first, second].map((n) => n.getAttribute('data-bot-id')!)
  assert.equal(p.panel.state().layout?.bots[botId].parent, parentId)
  await p.clock.advance(0)
  assert.deepEqual(p.applied(), [[{ baseRev: 3, op: { kind: 'setParent', botId, parentId } }]])
  answer(null)
  await p.clock.advance(0)
  assert.deepEqual(p.panel.state().layout, p.stored())
  assert.equal(p.panel.state().layout?.rev, 4)
})

test('an edit that conflicts is taken back, and the latest layout is got and shown', async () => {
  const p = await openEditing()
  p.setStored(manual({ rev: 9, groups: [{ id: 'g-1', name: '다른 이름', collapsed: false }] }))
  const gets = p.named('layout.get').length
  await p.makeGroup('새 그룹')
  assert.equal(p.named('layout.get').length, gets + 1)
  assert.ok(p.headings().includes('다른 이름 (0)'))
  assert.ok(!p.headings().some((h) => h.includes('새 그룹')))
  assert.equal(p.notice(), '')
})

test('an edit that could not be saved is taken back and told, until one is saved', async () => {
  const p = await openEditing()
  for (const code of ['invalid_params', 'action_failed']) {
    p.editWorker.refuse = code
    await p.makeGroup('새 그룹')
    assert.equal(p.notice(), '배치를 저장하지 못했습니다', code)
    assert.deepEqual(p.headings().filter((h) => h.includes('새 그룹')), [])
    assert.equal(p.panel.state().connection, 'connected')
  }
  await p.makeGroup('새 그룹')
  assert.equal(p.notice(), '')
  assert.ok(p.headings().includes('새 그룹 (0)'))
})

test('a layout the worker could not write is told until it writes one: neither a taken edit nor an older rev ends it', async () => {
  const p = await openEditing()
  const gets = p.named('layout.get').length
  await p.post('layout.changed', { rev: 3, saveFailed: 1, saveSeq: 1 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  await p.makeGroup('새 그룹')
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  await p.post('layout.changed', { rev: 2, saveFailed: 0, saveSeq: 0 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다', 'of an older rev')
  await p.post('layout.changed', { rev: 4, saveFailed: 0, saveSeq: 2 })
  assert.equal(p.notice(), '')
  await p.post('layout.changed', { rev: 3, saveFailed: 1, saveSeq: 1 })
  assert.equal(p.notice(), '', 'of an older rev')
  assert.ok(p.headings().includes('새 그룹 (0)'))
  assert.equal(p.named('layout.get').length, gets, 'how a save went is no new layout')
})

test('an edit refused at once is told until one is taken, also while other saves go well', async () => {
  const p = await openEditing()
  p.editWorker.refuse = 'invalid_params'
  await p.makeGroup('거절')
  await p.post('layout.changed', { rev: 3, saveFailed: 0, saveSeq: 1 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  await p.makeGroup('새 그룹')
  assert.equal(p.notice(), '')
})

test('a layout of a rev before the last write told is of a worker that started again, and its saves are told', async () => {
  const p = await openEditing()
  p.setStored(manual({ rev: 9 }))
  await p.post('layout.changed', { rev: 9, saveFailed: 1, saveSeq: 1 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  p.setStored(manual({ rev: 4 }))
  await p.post('layout.changed', { rev: 4 })
  assert.equal(p.notice(), '', 'what that worker has is written')
  p.setStored(manual({ rev: 5 }))
  await p.post('layout.changed', { rev: 5, saveFailed: 1, saveSeq: 2 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
})

test('a worker of older revs that tells of a failed write while it is connected to is believed', async () => {
  const p = await openEditing()
  p.setStored(manual({ rev: 9 }))
  await p.post('layout.changed', { rev: 9, saveFailed: 1, saveSeq: 1 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  p.setStored(manual({ rev: 4 }))
  p.worker.answers['layout.get'] = () => {
    void p.post('layout.changed', { rev: 4, saveFailed: 1, saveSeq: 2 })
    return p.stored()
  }
  p.editWorker.refuse = 'unavailable'
  await p.makeGroup('x')
  await p.clock.advance(5 * SECOND)
  await p.makeGroup('y')
  assert.ok(p.headings().includes('y (0)'))
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  await p.post('layout.changed', { rev: 5, saveFailed: 0, saveSeq: 3 })
  assert.equal(p.notice(), '')
})

test('a panel that lost the worker forgets how its saves went: the worker tells again when one failed', async () => {
  const p = await openEditing()
  await p.post('layout.changed', { rev: 3, saveFailed: 1, saveSeq: 1 })
  p.editWorker.refuse = 'unavailable'
  await p.makeGroup('x')
  await p.makeGroup('y')
  assert.equal(p.panel.state().connection, 'unreachable')
  await p.clock.advance(5 * SECOND)
  assert.deepEqual([p.panel.state().connection, p.notice()], ['connected', ''])
})

test('how saves went is told by the worker that answered last: one gone is not heard, and one that started again counts anew', async () => {
  const p = await openEditing()
  let saveState = { worker: 'one', seq: 0, rev: 3, failed: false }
  p.worker.answers['layout.get'] = () => ({ ...p.stored(), saveState })
  const gets = () => p.named('layout.get').length
  await p.post('layout.changed', { rev: 3, saveFailed: 1, saveSeq: 7, saveWorker: 'one' })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다', 'no answer said yet which worker it is')
  await p.post('layout.changed', { rev: 3 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다', 'an answer from before that write')
  assert.ok(!('saveState' in p.panel.state().layout!))

  saveState = { worker: 'two', seq: 0, rev: 3, failed: false }
  await p.post('layout.changed', { rev: 3 })
  assert.equal(p.notice(), '')
  const asked = gets()
  await p.post('layout.changed', { rev: 3, saveFailed: 1, saveSeq: 8, saveWorker: 'one' })
  assert.deepEqual([p.notice(), gets()], ['', asked + 1], 'it asks, in case that worker is a new one')
  await p.post('layout.changed', { rev: 3, saveFailed: 1, saveSeq: 1, saveWorker: 'two' })
  assert.deepEqual([p.notice(), gets()], ['배치를 저장하지 못했습니다', asked + 1])
  await p.post('layout.changed', { rev: 3, saveFailed: 0, saveSeq: 1, saveWorker: 'two' })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다', 'of no later write')

  saveState = { worker: 'three', seq: 1, rev: 3, failed: true }
  await p.post('layout.changed', { rev: 3 })
  await p.post('layout.changed', { rev: 3, saveFailed: 0, saveSeq: 9, saveWorker: 'two' })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  await p.post('layout.changed', { rev: 3, saveFailed: 0, saveSeq: 2, saveWorker: 'three' })
  assert.equal(p.notice(), '')
})

test('a save told without its place among the writes counts unless it is of an older rev', async () => {
  const p = await openEditing()
  await p.post('layout.changed', { rev: 3, saveFailed: 1 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  await p.post('layout.changed', { rev: 2, saveFailed: 0 })
  assert.equal(p.notice(), '배치를 저장하지 못했습니다')
  await p.post('layout.changed', { rev: 3, saveFailed: 0 })
  assert.equal(p.notice(), '')
})

for (const code of ['unavailable', 'timeout', 'unknown_method']) {
  test(`an edit while the worker is gone (${code}) is taken back, and the panel waits for the worker`, async () => {
    const p = await openEditing()
    p.editWorker.refuse = code
    await p.makeGroup('새 그룹')
    assert.equal(p.notice(), '연결을 기다리는 중')
    assert.deepEqual(p.headings().filter((h) => h.includes('새 그룹')), [])
    await p.clock.advance(5 * SECOND)
    assert.equal(p.panel.state().connection, 'connected')
    assert.equal(p.notice(), '배치를 저장하지 못했습니다', 'the edit is still not saved')
  })
}

test('a conflict whose latest layout cannot be got says the worker is gone, and gets it later', async () => {
  const p = await openEditing()
  p.editWorker.refuse = 'conflict'
  const get = p.worker.answers['layout.get']
  p.worker.answers['layout.get'] = () => {
    throw refused('unavailable')
  }
  await p.makeGroup('새 그룹')
  assert.equal(p.notice(), '연결을 기다리는 중')
  p.worker.answers['layout.get'] = get
  await p.clock.advance(5 * SECOND)
  assert.equal(p.notice(), '')
})

test('edits are undone by Ctrl+Z and by the button, and no more after another panel edited', async () => {
  const p = await openEditing()
  await p.makeGroup('하나')
  await p.makeGroup('둘')
  p.shownPanel().fire('keydown', { key: 'z', ctrlKey: true })
  await p.clock.advance(0)
  assert.deepEqual(p.applied().at(-1), [{ baseRev: 5, op: { kind: 'groupDelete', groupId: 'g-3' } }])
  assert.ok(p.root.onlyButton('실행 취소'))
  await p.post('layout.changed', { rev: p.stored().rev })
  assert.ok(p.root.onlyButton('실행 취소'), 'its own edit is not another panel')
  p.setStored({ ...p.stored(), rev: 20 })
  await p.post('layout.changed', { rev: 20 })
  assert.throws(() => p.root.onlyButton('실행 취소'))
})

test('a disposed panel shows nothing more of an edit that is answered later', async () => {
  const p = await openEditing()
  let answer: (value: unknown) => void = () => undefined
  p.editWorker.hold = new Promise((resolve) => (answer = resolve))
  await p.makeGroup('새 그룹')
  p.panel.dispose()
  const before = p.panel.state()
  answer(null)
  await p.clock.advance(60 * SECOND)
  assert.equal(p.panel.state(), before)
})
