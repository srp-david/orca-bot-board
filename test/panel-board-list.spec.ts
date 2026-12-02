// The status list of the board as drawn, and the two views together (docs/design.md 3.1, 3.3).
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { NavigateTarget } from '../src/navigate.ts'
import { initialState, reduce, type BoardFilter, type PanelEvent, type PanelState } from '../src/panel/store.ts'
import { createTabPanels } from '../src/panel/views/tab-panels.ts'
import type { Agent, Automation, Bot, Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { FakeDocument, asDocument, asFake, demoBoard } from './panel-fakes.ts'

afterEach(() => setLanguage('ko'))

const hub = demoBoard('hub')

/** The tab panels on the board tab, in the list view. */
function openList(snapshot: Snapshot, ...events: PanelEvent[]) {
  const document = new FakeDocument()
  const targets: NavigateTarget[] = []
  const start: PanelEvent[] = [
    { type: 'snapshot.received', snapshot, at: snapshot.builtAt },
    { type: 'tab.selected', tab: 'board' },
    { type: 'boardView.selected', view: 'list' },
  ]
  let state: PanelState = [...start, ...events].reduce(reduce, initialState())
  const dispatch = (event: PanelEvent) => {
    state = reduce(state, event)
    panels.update(state, snapshot.builtAt)
  }
  const panels = createTabPanels(asDocument(document), {
    clearFilter: () => dispatch({ type: 'filter.cleared' }),
    selectView: (view) => dispatch({ type: 'boardView.selected', view }),
    toggleSecondaryEdges: () => dispatch({ type: 'secondaryEdges.toggled' }),
    selectBot: (botId) => dispatch({ type: 'bot.selected', botId }),
    navigate: (target) => void targets.push(target),
  })
  document.body.append(...panels.els.map(asFake))
  panels.update(state, snapshot.builtAt)
  const root = document.body
  const shownNodes = () => root.byClass('bot-node').filter((n) => n.shown())
  return {
    root, targets, dispatch, state: () => state,
    ids: () => shownNodes().map((n) => n.getAttribute('data-bot-id')),
    node: (botId: string) => shownNodes().find((n) => n.getAttribute('data-bot-id') === botId)!,
    press: (botId: string) => shownNodes().find((n) => n.getAttribute('data-bot-id') === botId)!.byClass('bot-main')[0].click(),
    chips: () => root.byClass('filter-chip').filter((c) => c.shown()).map((c) => c.visibleText()),
    agentsOf: (botId: string) =>
      root.byClass('bot-row').find((r) => r.byClass('bot-node')[0].getAttribute('data-bot-id') === botId)!
        .byClass('bot-agents').filter((a) => a.shown()).flatMap((a) => a.byClass('agent')),
    expandedIds: () => shownNodes().filter((n) => n.byClass('bot-main')[0].getAttribute('aria-expanded') === 'true').map((n) => n.getAttribute('data-bot-id')),
  }
}

const none = { needsYou: 0, inProgress: 0, waiting: 0, planned: 0 }
const bot = (name: string, change: Partial<Bot> = {}): Bot => ({ ...hub.snapshot.bots[0], id: name, name, counts: none, working: 0, ...change })
const agent = (botId: string | null, change: Partial<Agent> = {}): Agent => ({
  key: `ag-${botId}`, botId, kind: 'agent', provider: 'codex', state: 'working', title: '', workspace: 'ws-1', since: null, canFocus: true, ...change,
})
const automation = (botId: string | null, lastRun: Automation['lastRun']): Automation => ({ ...hub.snapshot.automations[0], id: `au-${botId}`, botId, lastRun })

const snapshotOf = (bots: Bot[], change: Partial<Snapshot> = {}): Snapshot => ({
  ...hub.snapshot, bots, items: [], agents: [], automations: [], signals: [], graph: { edges: [], structure: 'flat' }, ...change,
})

test('bots go decisions, blocked or failed, working, waiting, idle; alike ones by name, then by id', () => {
  const p = openList(snapshotOf(
    [
      bot('idle-b'), bot('idle-a'), bot('waiting', { counts: { ...none, waiting: 1 } }), bot('working', { working: 1 }),
      bot('worker-failed'), bot('automation-failed'), bot('agent-blocked', { working: 2 }),
      bot('decides', { counts: { ...none, needsYou: 1, waiting: 1 } }),
      bot('2', { name: 'same' }), bot('1', { name: 'same' }),
    ],
    {
      agents: [
        agent('agent-blocked', { state: 'blocked' }), agent('worker-failed', { kind: 'worker', state: 'failed' }),
        agent('idle-a', { state: 'failed' }), agent('idle-b', { kind: 'worker', state: 'blocked' }),
      ],
      automations: [automation('automation-failed', 'failed'), automation('waiting', 'skipped')],
    },
  ))
  assert.deepEqual(p.ids(), [
    'decides', 'agent-blocked', 'automation-failed', 'worker-failed', 'working', 'waiting', 'idle-a', 'idle-b', '1', '2',
  ])
})

test('the demo hub, in order', () => {
  const p = openList(hub.snapshot)
  assert.deepEqual(p.ids(), ['bot-a', 'bot-b', 'bot-c', 'hub', 'bot-e', 'bot-d'].map(hub.id))
})

const filtered = (snapshot: Snapshot, boardFilter: NonNullable<BoardFilter>) => openList(snapshot, { type: 'score.picked', target: boardFilter })

const filterable = snapshotOf(
  [bot('a', { working: 1, provider: 'claude' }), bot('b', { working: 1 }), bot('c', { provider: 'codex' }), bot('d'), bot('e')],
  {
    agents: [
      agent('a', { provider: 'codex' }), agent('b', { provider: 'claude' }), agent('c', { provider: 'codex', state: 'blocked' }),
      agent('d', { provider: 'codex', kind: 'worker' }), agent('e', { kind: 'worker', state: 'blocked' }),
      agent('d', { key: 'wk-d', kind: 'worker', state: 'failed' }), agent('b', { key: 'ag-b2', state: 'failed' }), agent(null, { provider: 'codex' }),
    ],
    automations: [automation('e', 'failed'), automation(null, 'failed')],
  },
)

for (const [name, filter, ids, chip] of [
  ['working: bots at work', { kind: 'working' }, ['a', 'b'], '실행 중'],
  ['provider: bots with a working agent of it, whatever runs the bot itself', { kind: 'provider', provider: 'codex' }, ['a'], 'codex 실행 중'],
  ['blocked: bots with a blocked agent, not a blocked worker', { kind: 'blocked' }, ['c'], '막힘'],
  ['failed: bots with a failed worker or automation, not a failed agent', { kind: 'failed' }, ['d', 'e'], '실패'],
] as const) {
  test(`filter ${name}`, () => {
    const p = filtered(filterable, filter)
    assert.deepEqual(p.ids(), ids)
    assert.deepEqual(p.chips(), [chip])
    p.root.onlyButton('거르기 지우기').click()
    assert.deepEqual([p.ids().length, p.chips()], [5, []])
  })
}

test('the provider filter keeps as many bots as the scoreboard counts in the demo', () => {
  for (const [provider, count] of Object.entries(hub.snapshot.score.byProvider)) {
    assert.equal(filtered(hub.snapshot, { kind: 'provider', provider }).ids().length, count, provider)
  }
})

test('a filter no bot fits says so', () => {
  const p = filtered(snapshotOf([bot('a')]), { kind: 'blocked' })
  assert.deepEqual(p.ids(), [])
  assert.match(p.root.visibleText(), /조건에 맞는 봇이 없습니다/)
  p.root.onlyButton('거르기 지우기').click()
  assert.doesNotMatch(p.root.visibleText(), /조건에 맞는 봇이 없습니다/)
})

test('the filter counts for the list only: the graph shows every bot and no chip, and the list is filtered again after it', () => {
  const p = filtered(filterable, { kind: 'blocked' })
  p.root.onlyButton('관계 그래프').click()
  assert.deepEqual([p.ids().length, p.chips()], [5, []])
  p.root.onlyButton('상태 목록').click()
  assert.deepEqual([p.ids(), p.chips()], [['c'], ['막힘']])
})

test('under each bot are its agents and workers, and pressing one goes there', () => {
  const p = openList(hub.snapshot)
  const [first, second, ...rest] = p.agentsOf(hub.id('hub'))
  assert.deepEqual(rest, [])
  assert.equal(first.accessibleName(), '실행 중 에이전트 claude 주간 점검 총괄 hub-1 · 이동')
  assert.equal(second.accessibleName(), '실행 중 작업자 claude 주간 점검 총괄 hub-1 · 이동')
  first.click()
  second.click()
  assert.deepEqual(p.targets, [{ kind: 'agent', key: 'ag-e35467a0' }, { kind: 'agent', key: 'wk-08e770a6' }])
  assert.deepEqual(p.agentsOf(hub.id('bot-d')), [])
  assert.match(p.agentsOf(hub.id('bot-b'))[0].accessibleName(), /^막힘 에이전트/)
})

test('each line of the list has when the items were read, and its home button goes to the bot', () => {
  const p = openList(hub.snapshot)
  for (const id of p.ids()) assert.match(p.node(id!).visibleText(), /활동 5분 전.*항목 읽음 지금/)
  p.root.onlyButton('bot-c 홈으로 이동').click()
  assert.deepEqual(p.targets, [{ kind: 'bot', botId: hub.id('bot-c') }])
})

test('pressing a bot opens its card under it; its worker is listed there too', () => {
  const p = openList(hub.snapshot)
  p.press(hub.id('hub'))
  const row = p.root.byClass('bot-row').find((r) => r.byClass('bot-card').length > 0)!
  assert.equal(row.byClass('bot-node')[0].getAttribute('data-bot-id'), hub.id('hub'))
  assert.match(row.byClass('bot-card')[0].visibleText(), /지금 하는 일.*주간 점검 총괄.*시작한 작업자/)
  p.press(hub.id('hub'))
  assert.equal(p.root.byClass('bot-card').length, 0)
})

test('the selected bot stays selected, with its card, from the graph to the list and back', () => {
  const p = openList(hub.snapshot)
  p.root.onlyButton('관계 그래프').click()
  p.press(hub.id('bot-c'))
  const card = () => p.root.byClass('bot-card').filter((c) => c.shown()).map((c) => c.byClass('card-name')[0].visibleText())
  for (const view of ['상태 목록', '관계 그래프', '상태 목록']) {
    p.root.onlyButton(view).click()
    assert.equal(p.state().selectedBotId, hub.id('bot-c'))
    assert.deepEqual(p.expandedIds(), [hub.id('bot-c')])
    assert.deepEqual(card(), ['bot-c'])
  }
  p.dispatch({ type: 'snapshot.received', snapshot: { ...hub.snapshot, rev: 2, bots: hub.snapshot.bots.filter((b) => b.name !== 'bot-c') }, at: 0 })
  assert.deepEqual([p.expandedIds(), card()], [[], []])
})

test('a row stays the same element when its place changes, so a button in it can keep the focus', () => {
  const p = openList(hub.snapshot)
  const before = p.node(hub.id('bot-d'))
  const bots = hub.snapshot.bots.map((b) => (b.name === 'bot-d' ? { ...b, counts: { ...b.counts, needsYou: 1 } } : b))
  p.dispatch({ type: 'snapshot.received', snapshot: { ...hub.snapshot, rev: 2, bots }, at: 0 })
  assert.equal(p.node(hub.id('bot-d')), before)
  assert.equal(p.ids()[3], hub.id('bot-d'))
})

test('the board tab is no longer announced as not ready; with no bots, or before the first snapshot, it says so', () => {
  const p = openList(hub.snapshot)
  assert.doesNotMatch(p.root.visibleText(), /준비 중/)
  p.dispatch({ type: 'snapshot.received', snapshot: snapshotOf([]), at: 0 })
  assert.match(p.root.visibleText(), /아직 봇이 없습니다/)
  assert.equal(p.root.byClass('board')[0].shown(), false)
})

test('in English no Korean is left, but what the bots say themselves', () => {
  const p = openList(snapshotOf([bot('a', { lastSaid: null })], { agents: [agent('a')] }))
  p.press('a')
  setLanguage('en')
  p.dispatch({ type: 'boardView.selected', view: 'list' })
  assert.doesNotMatch(p.root.visibleText(), /[가-힣]/)
})
