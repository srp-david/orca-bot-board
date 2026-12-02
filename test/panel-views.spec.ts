// The scoreboard and the header as drawn, from demo snapshots (docs/design.md 3, 3.1, 11, 14).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import { initialState, reduce, type PanelEvent, type PanelState, type ScoreTarget, type Tab } from '../src/panel/store.ts'
import { createHeader } from '../src/panel/views/header.ts'
import { createScoreboard } from '../src/panel/views/scoreboard.ts'
import type { Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { FakeDocument, asDocument, asFake } from './panel-fakes.ts'
import { HOUR, MINUTE, SECOND } from './schedule-fakes.ts'
import { expectedPath } from './snapshot-fixtures.ts'

afterEach(() => setLanguage('ko'))

const hub = JSON.parse(readFileSync(expectedPath('hub'), 'utf8')) as Snapshot
const AT = hub.builtAt

const run = (...events: PanelEvent[]): PanelState => events.reduce(reduce, initialState())
const withHub = (change: Partial<Snapshot> = {}): PanelState =>
  run({ type: 'snapshot.received', snapshot: { ...hub, ...change }, at: AT }, { type: 'connected' })

function scoreboard() {
  const picked: ScoreTarget[] = []
  const view = createScoreboard(asDocument(new FakeDocument()), (target) => picked.push(target))
  return { picked, el: asFake(view.el), update: (state: PanelState) => view.update(state) }
}

function header() {
  const document = new FakeDocument()
  const actions: (Tab | 'refresh')[] = []
  const view = createHeader(asDocument(document), {
    selectTab: (tab) => actions.push(tab),
    refresh: () => actions.push('refresh'),
  })
  return { document, actions, el: asFake(view.el), update: (state: PanelState, now = AT) => view.update(state, now) }
}

test('scoreboard: working, each provider at work, decisions, blocked and failed, each number with a name', () => {
  const board = scoreboard()
  board.update(withHub())
  const names = board.el.all((el) => el.tagName === 'BUTTON').map((el) => el.accessibleName())
  assert.deepEqual(names, ['실행 중 2건', 'antigravity 실행 중 1건', 'claude 실행 중 1건', '결정 대기 4건', '막힘 1건 (추정)', '실패 2건 (추정)'])
})

test('scoreboard: a provider with nothing running is hidden, the busier one comes first', () => {
  const board = scoreboard()
  board.update(withHub({ score: { ...hub.score, byProvider: { claude: 1, codex: 3, idle: 0 } } }))
  const names = board.el.byClass('score-provider').map((el) => el.accessibleName())
  assert.deepEqual(names, ['codex 실행 중 3건', 'claude 실행 중 1건'])
})

test('scoreboard: pressing a number says which one', () => {
  const board = scoreboard()
  board.update(withHub())
  for (const name of ['실행 중 2건', 'claude 실행 중 1건', '결정 대기 4건', '막힘 1건 (추정)', '실패 2건 (추정)']) board.el.onlyButton(name).click()
  assert.deepEqual(board.picked, [
    { kind: 'working' }, { kind: 'provider', provider: 'claude' }, { kind: 'needsYou' }, { kind: 'blocked' }, { kind: 'failed' },
  ])
})

test('scoreboard: a provider button stays the same element while its number changes, so focus stays', () => {
  const board = scoreboard()
  board.update(withHub())
  const claude = board.el.onlyButton('claude 실행 중 1건')
  board.update(withHub({ score: { ...hub.score, byProvider: { claude: 5 } } }))
  assert.equal(board.el.onlyButton('claude 실행 중 5건'), claude)
  assert.equal(board.el.byClass('score-provider').length, 1)
})

test('scoreboard: a provider named like an object member is drawn as any other', () => {
  const board = scoreboard()
  board.update(withHub({ score: { ...hub.score, byProvider: { constructor: 2 } } }))
  assert.deepEqual(board.el.byClass('score-provider').map((el) => el.accessibleName()), ['constructor 실행 중 2건'])
})

test('scoreboard: no number is made up before the first snapshot', () => {
  const board = scoreboard()
  board.update(initialState())
  assert.equal(board.el.all((el) => el.tagName === 'BUTTON' && el.shown()).length, 0)
  assert.doesNotMatch(board.el.visibleText(), /\d/)
})

test('scoreboard: a zero is marked, so it is not made to stand out', () => {
  const board = scoreboard()
  board.update(withHub({ score: { ...hub.score, needsYou: 0 } }))
  const decisions = board.el.onlyButton('결정 대기 0건')
  assert.equal(decisions.getAttribute('data-zero'), '')
  assert.equal(board.el.onlyButton('막힘 1건 (추정)').getAttribute('data-zero'), null)
  board.update(withHub())
  assert.equal(decisions.getAttribute('data-zero'), null)
})

test('scoreboard: the language changes on the next update', () => {
  const board = scoreboard()
  board.update(withHub())
  setLanguage('en')
  board.update(withHub())
  const names = board.el.all((el) => el.tagName === 'BUTTON').map((el) => el.accessibleName())
  assert.deepEqual(names, ['2 working', '1 working: antigravity', '1 working: claude', '4 decisions waiting', '1 blocked (est.)', '2 failed (est.)'])
  assert.doesNotMatch(board.el.visibleText(), /[가-힣]/)
})

test('header: three tabs, the chosen one selected and the only one in the tab order', () => {
  const view = header()
  view.update(withHub())
  assert.equal(view.el.byRole('tablist').length, 1)
  const tabs = view.el.byRole('tab')
  assert.deepEqual(tabs.map((t) => t.accessibleName()), ['결정 대기 4건', '봇 보드', '최근 흐름'])
  assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['true', 'false', 'false'])
  assert.deepEqual(tabs.map((t) => t.tabIndex), [0, -1, -1])
  view.update(reduce(withHub(), { type: 'tab.selected', tab: 'flows' }))
  assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['false', 'false', 'true'])
  assert.deepEqual(tabs.map((t) => t.tabIndex), [-1, -1, 0])
})

test('header: with no decision waiting the decisions tab has no number', () => {
  const view = header()
  view.update(withHub({ score: { ...hub.score, needsYou: 0 } }))
  assert.equal(view.el.byRole('tab')[0].accessibleName(), '결정 대기')
})

test('header: tabs change by click, and by arrow, Home and End keys which move the focus too', () => {
  const view = header()
  view.update(withHub())
  const [decisions, board, flows] = view.el.byRole('tab')
  board.click()
  assert.equal(decisions.fire('keydown', { key: 'ArrowRight' }).defaultPrevented, true)
  assert.equal(view.document.activeElement, board)
  decisions.fire('keydown', { key: 'ArrowLeft' })
  assert.equal(view.document.activeElement, flows)
  flows.fire('keydown', { key: 'ArrowRight' })
  flows.fire('keydown', { key: 'Home' })
  decisions.fire('keydown', { key: 'End' })
  assert.equal(decisions.fire('keydown', { key: 'a' }).defaultPrevented, false)
  assert.deepEqual(view.actions, ['board', 'board', 'flows', 'decisions', 'decisions', 'flows'])
})

test('header: the refresh button refreshes', () => {
  const view = header()
  view.update(withHub())
  view.el.onlyButton('새로고침').click()
  assert.deepEqual(view.actions, ['refresh'])
})

const updated = (view: ReturnType<typeof header>) => view.el.byClass('updated')[0].visibleText()

test('header: how long ago something was last read, in the language of the screen', () => {
  const view = header()
  view.update(withHub(), AT + 12 * SECOND)
  assert.equal(updated(view), '12초 전')
  view.update(withHub(), AT + 59_999)
  assert.equal(updated(view), '59초 전')
  view.update(withHub(), AT + 3 * MINUTE + 59 * SECOND)
  assert.equal(updated(view), '3분 전')
  view.update(withHub(), AT + 2 * HOUR)
  assert.equal(updated(view), '2시간 전')
  view.update(withHub(), AT + 72 * HOUR)
  assert.equal(updated(view), '3일 전')
  view.update(withHub(), AT - HOUR)
  assert.equal(updated(view), '지금', 'a clock a little behind never shows the future')
  setLanguage('en')
  view.update(withHub(), AT + 12 * SECOND)
  assert.equal(updated(view), '12 seconds ago')
})

test('header: the newest good read counts, and nothing read yet says so', () => {
  const view = header()
  const sources = hub.sources.map((s, i) => ({ ...s, lastOkAt: i === 0 ? AT : AT - HOUR }))
  view.update(withHub({ sources }), AT + 5 * SECOND)
  assert.equal(updated(view), '5초 전')
  view.update(withHub({ sources: hub.sources.map((s) => ({ ...s, ok: false, lastOkAt: null })) }), AT)
  assert.equal(updated(view), '아직 읽지 않음')
})

test('header: while a refresh goes on its progress takes the place of the time, until it is done', () => {
  const view = header()
  view.update(reduce(withHub(), { type: 'progress', done: 3, total: 9 }), AT)
  assert.equal(updated(view), '읽는 중 3/9')
  view.update(reduce(withHub(), { type: 'progress', done: 9, total: 9 }), AT)
  assert.equal(updated(view), '지금')
})

test('header: a refresh asked for again too soon is told so for three seconds', () => {
  const view = header()
  const state = reduce(withHub(), { type: 'refresh.refused', at: AT })
  view.update(state, AT + 2 * SECOND)
  assert.equal(updated(view), '방금 읽었습니다')
  view.update(state, AT + 3 * SECOND)
  assert.equal(updated(view), '3초 전')
})

const notice = (view: ReturnType<typeof header>) => view.el.byRole('status')[0]

test('header: the line is hidden and empty when all is well', () => {
  const view = header()
  view.update(withHub())
  assert.equal(notice(view).textContent, '')
  assert.equal(notice(view).shown(), false)
})

test('header: each thing that can be wrong has its line', () => {
  const view = header()
  const lineOf = (state: PanelState, now = AT) => {
    view.update(state, now)
    assert.equal(notice(view).shown(), true)
    return notice(view).textContent
  }
  const failing = (code: string) => withHub({
    sources: hub.sources.map((s) => (s.source === 'inbox' ? { ...s, ok: false, error: { code, message: '' } } : s)),
  })
  assert.equal(lineOf(run({ type: 'lost' })), '연결을 기다리는 중')
  assert.match(lineOf(failing('not_found')), /^Orca CLI를 찾지 못했습니다.*설정/)
  assert.match(lineOf(failing('runtime_unavailable')), /^Orca에 연결하지 못했습니다.*데이터 폴더/)
  assert.equal(lineOf(reduce(withHub(), { type: 'save.changed', failed: true })), '배치를 저장하지 못했습니다')
  assert.equal(lineOf(failing('timeout'), AT + 50 * SECOND), '메일을 50초째 못 읽음')
  assert.equal(lineOf(failing('timeout'), AT + 3 * MINUTE + 20 * SECOND), '메일을 3분째 못 읽음')
  assert.equal(lineOf(failing('timeout'), AT + 2 * HOUR), '메일을 2시간째 못 읽음')
  setLanguage('en')
  assert.equal(lineOf(failing('timeout'), AT + 3 * MINUTE), 'Could not read mail for 3 minutes')
})

test('header: the same line is not written again, so a screen reader hears it once', () => {
  const view = header()
  view.update(run({ type: 'lost' }), AT)
  const writes = notice(view).textWrites
  view.update(run({ type: 'lost' }), AT + 5 * SECOND)
  assert.equal(notice(view).textWrites, writes)
})

test('#17 AC-3: blocked and failed have the rules of what they count, as guesses; the other numbers have none', () => {
  const board = scoreboard()
  const titles = () => ['working', 'needsYou', 'blocked', 'failed'].map((kind) => board.el.byClass(`score-${kind}`)[0]!.getAttribute('title'))
  board.update(withHub({}))
  assert.deepEqual(titles(), [
    null,
    null,
    '추정 기준: 에이전트의 상태가 막힘(권한 확인 등)',
    '추정 기준: 마지막 실행 결과가 실패로 분류됨(이름에 fail·error·timeout)\n' +
      '추정 기준: 감독 작업자의 상태가 실패이거나 주의 표시에 실패·중단이 있음(최근 24시간, 시각을 모르면 포함)',
  ])
  setLanguage('en')
  board.update(withHub({}))
  for (const title of titles().slice(2)) assert.match(title!, /^Estimated when: /)
})

for (const [language, shown] of [
  ['ko', {
    blocked: ['! 1 막힘 (추정)', '막힘 1건 (추정)', /^추정 기준: /],
    failed: ['✕ 2 실패 (추정)', '실패 2건 (추정)', /^추정 기준: .*\n추정 기준: /],
  }],
  ['en', {
    blocked: ['! 1 blocked (est.)', '1 blocked (est.)', /^Estimated when: /],
    failed: ['✕ 2 failed (est.)', '2 failed (est.)', /^Estimated when: .*\nEstimated when: /],
  }],
] as const) {
  test(`#17 AC-3: ${language}: blocked and failed say that they are guesses, in what is seen and in their names, beside their rules`, () => {
    setLanguage(language)
    const board = scoreboard()
    board.update(withHub())
    for (const kind of ['blocked', 'failed'] as const) {
      const [text, name, title] = shown[kind]
      const cell = board.el.byClass(`score-${kind}`)[0]!
      assert.deepEqual([cell.visibleText(), cell.getAttribute('aria-label')], [text, name])
      assert.match(cell.getAttribute('title')!, title)
    }
    for (const kind of ['working', 'needsYou']) {
      const cell = board.el.byClass(`score-${kind}`)[0]!
      assert.doesNotMatch(`${cell.visibleText()} ${cell.getAttribute('aria-label')}`, /추정|est\./)
    }
  })
}
