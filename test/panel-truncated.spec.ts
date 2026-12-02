// What the board says when the snapshot was cut to fit 800 KiB: the counts are whole, the details are not (docs/design.md 5.1).
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { build } from '../src/model/snapshot.ts'
import { initialState, reduce, type BoardView, type PanelEvent, type PanelState, type ScoreTarget } from '../src/panel/store.ts'
import { createScoreboard } from '../src/panel/views/scoreboard.ts'
import { createTabPanels } from '../src/panel/views/tab-panels.ts'
import type { Bot, Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { FakeDocument, asDocument, asFake, noDecisions } from './panel-fakes.ts'
import { loadRaw } from './snapshot-fixtures.ts'

afterEach(() => setLanguage('ko'))

function wholeHub(): Snapshot {
  const { raw, baseTime } = loadRaw('hub')
  return build(raw, null, baseTime, null)
}

/** The demo hub with so many long questions that every agent, automation and other item is cut. */
function cutHub(): Snapshot {
  const { raw, baseTime } = loadRaw('hub')
  const read = Object.values(raw.items!).map((r) => r!.data!).find((d) => d.items.some((i) => i.status === 'needs_you'))!
  const asked = read.items.find((i) => i.status === 'needs_you')!
  for (let n = 0; n < 90; n++) {
    const uid = `00000000-0000-4000-8000-7${String(n).padStart(11, '0')}`
    read.items.push({ ...asked, uid, number: 1000 + n, question: { ...asked.question!, eventId: `ev_demo_${n}`, text: '가'.repeat(4000) } })
  }
  return build(raw, null, baseTime, null)
}

const whole = wholeHub()
const cut = cutHub()
const withCut = (snapshot: Snapshot, flags: Partial<Snapshot['truncated']>): Snapshot => ({ ...snapshot, truncated: { ...whole.truncated, ...flags } })

function open(snapshot: Snapshot, view: BoardView = 'list') {
  const document = new FakeDocument()
  const start: PanelEvent[] = [
    { type: 'snapshot.received', snapshot, at: snapshot.builtAt },
    { type: 'tab.selected', tab: 'board' },
    { type: 'boardView.selected', view },
  ]
  let state: PanelState = start.reduce(reduce, initialState())
  const update = () => {
    scoreboard.update(state)
    panels.update(state, snapshot.builtAt)
  }
  const dispatch = (event: PanelEvent) => {
    state = reduce(state, event)
    update()
  }
  const scoreboard = createScoreboard(asDocument(document), (target) => dispatch({ type: 'score.picked', target }))
  const panels = createTabPanels(asDocument(document), {
    clearFilter: () => dispatch({ type: 'filter.cleared' }),
    selectView: (view) => dispatch({ type: 'boardView.selected', view }),
    toggleSecondaryEdges: () => {},
    selectBot: (botId) => dispatch({ type: 'bot.selected', botId }),
    navigate: () => {},
  }, noDecisions(document))
  const root = document.body
  root.append(asFake(scoreboard.el), ...panels.els.map(asFake))
  update()
  const shown = (className: string) => root.byClass(className).filter((n) => n.shown())
  return {
    root,
    pick: (target: ScoreTarget) => dispatch({ type: 'score.picked', target }),
    pressProvider: (provider: string) =>
      root.all((n) => n.className === 'score score-provider' && n.shown()).find((b) => b.accessibleName().includes(provider))!.click(),
    names: () => shown('bot-node').map((n) => n.byClass('bot-name')[0].visibleText()),
    badges: (kind: string) =>
      shown('bot-node').flatMap((n) =>
        n.byClass(`bot-badge-${kind}`).filter((b) => b.shown()).map((b) => [n.byClass('bot-name')[0].visibleText(), b.visibleText()])),
    list: () => shown('bot-list')[0].visibleText(),
    select: (name: string) => shown('bot-main').find((b) => b.byClass('bot-name')[0].visibleText() === name)!.click(),
    part: (title: string) =>
      shown('card-part').find((s) => s.byClass('card-title')[0].visibleText() === title)!
        .byClass('card-line').filter((l) => l.shown()).map((l) => l.visibleText()),
  }
}

const OMITTED = '일부 상세가 생략됨'
const NONE = /조건에 맞는 봇이 없습니다/
const AGENTS_OMITTED = /스냅숏 크기 제한으로 에이전트 일부가 생략되어 거르기 결과가 불완전할 수 있습니다/
const AUTOMATIONS_OMITTED = /스냅숏 크기 제한으로 자동화 일부가 생략되어 거르기 결과가 불완전할 수 있습니다/
const BOTH_OMITTED = /스냅숏 크기 제한으로 에이전트와 자동화 일부가 생략되어 거르기 결과가 불완전할 수 있습니다/

test('the cut snapshot has the counts but no details', () => {
  const { items, agents, automations } = cut.truncated
  assert.deepEqual([items, agents, automations], [true, true, true])
  assert.deepEqual([cut.agents, cut.automations], [[], []])
  assert.equal(cut.bots.find((b) => b.name === 'hub')!.counts.inProgress, 1)
  assert.ok(cut.items.every((i) => i.status === 'needs_you'))
  assert.equal(cut.score.byProvider.claude, 1)
})

for (const view of ['graph', 'list'] as const) {
  test(`${view}: the card of a cut snapshot says how many are in progress and that details are left out, not that there are none`, () => {
    const p = open(cut, view)
    p.select('hub')
    assert.deepEqual(p.part('지금 하는 일'), ['진행 중 1', OMITTED])
    assert.deepEqual(p.part('시작한 작업자'), [OMITTED])
    assert.deepEqual(p.part('다음 자동화'), [OMITTED])
  })

  test(`${view}: with nothing cut, an empty part says there is none`, () => {
    const p = open(whole, view)
    p.select('bot-e')
    assert.deepEqual(p.part('지금 하는 일'), ['진행 중인 항목이 없습니다'])
    assert.deepEqual(p.part('시작한 작업자'), ['시작한 작업자가 없습니다'])
    assert.deepEqual(p.part('다음 자동화'), ['예정된 자동화가 없습니다'])
  })
}

test('with a part of the items in progress, the card has the count, those items and that the others are left out', () => {
  const hub = whole.bots.find((b) => b.name === 'hub')!
  const item = whole.items.find((i) => i.botId === hub.id && i.status === 'in_progress')!
  const line = `#${item.number} ${item.title}`
  const two: Bot = { ...hub, counts: { ...hub.counts, inProgress: 2 } }
  for (const items of [true, false]) {
    const p = open(withCut({ ...whole, bots: whole.bots.map((b) => (b === hub ? two : b)) }, { items }))
    p.select('hub')
    assert.deepEqual(p.part('지금 하는 일'), ['진행 중 2', line, OMITTED])
  }
  const p = open(withCut(whole, { items: true }))
  p.select('hub')
  assert.deepEqual(p.part('지금 하는 일'), [line], 'all of them are there')
})

test('only what was cut is said to be left out; the other empty parts say there is none', () => {
  const texts = (flags: Partial<Snapshot['truncated']>) => {
    const p = open(withCut(whole, flags))
    p.select('bot-e')
    return ['지금 하는 일', '시작한 작업자', '다음 자동화'].map((title) => p.part(title).join())
  }
  const none = ['진행 중인 항목이 없습니다', '시작한 작업자가 없습니다', '예정된 자동화가 없습니다']
  assert.deepEqual(texts({ items: true }), [OMITTED, none[1], none[2]])
  assert.deepEqual(texts({ agents: true }), [none[0], OMITTED, none[2]])
  assert.deepEqual(texts({ automations: true }), [none[0], none[1], OMITTED])
  assert.deepEqual(texts({ flows: true, questions: true }), none)
})

test('a provider the scoreboard counts but whose agents were cut: the list says it may be incomplete, not that no bot fits', () => {
  const p = open(cut, 'graph')
  p.pressProvider('claude')
  assert.deepEqual(p.names(), [])
  assert.match(p.list(), AGENTS_OMITTED)
  assert.doesNotMatch(p.list(), NONE)
  p.root.onlyButton('거르기 지우기').click()
  assert.equal(p.names().length, whole.bots.length)
  assert.doesNotMatch(p.list(), AGENTS_OMITTED)
})

test('a provider with no bot in a snapshot that was not cut: no bot fits', () => {
  const p = open(whole)
  p.pick({ kind: 'provider', provider: 'codex-none' })
  assert.deepEqual(p.names(), [])
  assert.match(p.list(), NONE)
  assert.doesNotMatch(p.list(), /생략/)
})

for (const [kind, notice, names] of [['blocked', AGENTS_OMITTED, ['bot-b']], ['failed', BOTH_OMITTED, ['bot-a']]] as const) {
  test(`filter ${kind}: with what it looks at cut, the list may be incomplete`, () => {
    const p = open(cut)
    p.pick({ kind })
    assert.deepEqual(p.names(), names)
    assert.match(p.list(), notice)
    assert.doesNotMatch(p.list(), NONE)
  })
}

for (const view of ['graph', 'list'] as const) {
  test(`${view}: a bot whose blocked agent was cut still has its blocked badge, from the signal that is left`, () => {
    const botB = cut.bots.find((b) => b.name === 'bot-b')!
    assert.deepEqual(cut.signals.filter((s) => s.kind === 'blocked-agent').map((s) => s.botId), [botB.id])
    assert.deepEqual([cut.agents, cut.score.blocked], [[], 1])
    const p = open(cut, view)
    assert.deepEqual(p.badges('blocked'), [['bot-b', '! 막힘 1 (추정)']])
    p.pick({ kind: 'blocked' })
    assert.deepEqual(p.names(), ['bot-b'])
    assert.deepEqual(p.badges('blocked'), [['bot-b', '! 막힘 1 (추정)']])
  })
}

test('a snapshot that counts a blocked agent but has no signals: the agents tell whose it is', () => {
  const p = open({ ...whole, signals: [] })
  assert.deepEqual(p.badges('blocked').map(([bot]) => bot), ['bot-b'])
  p.pick({ kind: 'blocked' })
  assert.deepEqual(p.names(), ['bot-b'])
  const none = open({ ...whole, signals: [], score: { ...whole.score, blocked: 0 } })
  assert.deepEqual(none.badges('blocked'), [])
})

test('a blocked agent no signal tells of is not counted beside those the signals tell of', () => {
  const botA = whole.bots.find((b) => b.name === 'bot-a')!
  const blocked = whole.agents.find((a) => a.kind === 'agent' && a.state === 'blocked')!
  const p = open({ ...whole, agents: [...whole.agents, { ...blocked, key: 'ag-more', botId: botA.id }] })
  assert.deepEqual(p.badges('blocked').map(([bot]) => bot), ['bot-b'])
})

test('the notice stands above the bots that are left', () => {
  const p = open(withCut(whole, { agents: true }))
  p.pick({ kind: 'blocked' })
  assert.deepEqual(p.names(), ['bot-b'])
  assert.match(p.list(), /불완전할 수 있습니다.*bot-b/)
})

test('filter working: the number of working agents of each bot is whole, so every one of them is listed', () => {
  const p = open(cut)
  p.pick({ kind: 'working' })
  const working = whole.bots.filter((b) => b.working > 0).map((b) => b.name)
  assert.ok(working.length > 0)
  assert.deepEqual(p.names().sort(), working.sort())
  assert.match(p.list(), AGENTS_OMITTED)
})

test('with automations cut and no agent, only the failed filter may be incomplete', () => {
  const signals = whole.signals.filter((s) => s.kind !== 'blocked-agent')
  const p = open(withCut({ ...whole, agents: [], automations: [], signals }, { automations: true }))
  p.pick({ kind: 'failed' })
  assert.match(p.list(), AUTOMATIONS_OMITTED)
  assert.doesNotMatch(p.list(), NONE)
  p.pick({ kind: 'blocked' })
  assert.match(p.list(), NONE)
  assert.doesNotMatch(p.list(), /생략/)
})

test('in English no Korean is left, but what the bots say themselves', () => {
  setLanguage('en')
  const p = open({ ...cut, items: [], bots: cut.bots.map((b) => ({ ...b, lastSaid: null })) })
  p.select('hub')
  assert.deepEqual(p.part('Doing now'), ['In progress 1', 'Some details omitted'])
  assert.doesNotMatch(p.list(), /[가-힣]/)
  p.pick({ kind: 'provider', provider: 'claude' })
  assert.match(p.list(), /Some agents were omitted due to the snapshot size limit; filtered results may be incomplete/)
  assert.doesNotMatch(p.list(), /[가-힣]|No bot fits/)
  const q = open(withCut({ ...whole, agents: [], automations: [] }, { automations: true }))
  q.pick({ kind: 'failed' })
  assert.match(q.list(), /Some automations were omitted due to the snapshot size limit; filtered results may be incomplete/)
})
