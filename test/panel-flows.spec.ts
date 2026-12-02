// The recent mail as drawn (docs/design.md 3.4, 10).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import { initialState, reduce, type PanelState } from '../src/panel/store.ts'
import { createFlows } from '../src/panel/views/flows.ts'
import type { Flow, NavigateTarget, Party, Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { FakeDocument, asDocument, asFake, type FakeElement } from './panel-fakes.ts'
import { HOUR, MINUTE, SECOND } from './schedule-fakes.ts'
import { expectedPath } from './snapshot-fixtures.ts'

afterEach(() => setLanguage('ko'))

const demo = JSON.parse(readFileSync(expectedPath('hub'), 'utf8')) as Snapshot
const AT = demo.builtAt
const [HUB, A, B] = demo.bots.map((b): Party => ({ kind: 'bot', botId: b.id }))
const WORKER: Party = { kind: 'worker' }
const RUN: Party = { kind: 'run' }

const mail = (id: string, from: Party, to: Party, change: Partial<Flow> = {}): Flow =>
  ({ id, at: AT - MINUTE, kind: 'status', from, to, subject: `subject ${id}`, firstLine: `first line ${id}`, itemNumbers: [], ...change })

function stateWith(flows: Flow[], change: Partial<Snapshot> = {}): PanelState {
  return reduce(initialState(), { type: 'snapshot.received', snapshot: { ...demo, flows, ...change }, at: AT })
}

function open(state: PanelState, now = AT) {
  const document = new FakeDocument()
  const moves: NavigateTarget[] = []
  const view = createFlows(asDocument(document), (target) => moves.push(target))
  const el = asFake(view.el)
  view.update(state, now)
  const shown = (className: string) => el.byClass(className).filter((n) => n.shown())
  return {
    document, moves, el,
    update: (next: PanelState, at = AT) => view.update(next, at),
    lines: () => shown('flow-mail'),
    text: (className: string) => shown(className).map((n) => n.visibleText()),
    shown,
  }
}

const part = (line: FakeElement, className: string) => line.byClass(className).map((n) => n.visibleText()).join(' ')

test('AC-1: a line has who sent it, who it is for, its kind, its subject, its first line and its time', () => {
  const p = open(stateWith([
    mail('1', A, HUB, { subject: '환경 검증', firstLine: '환경을 고르는 중입니다.', at: AT - 3 * MINUTE, itemNumbers: [42, 7] }),
  ]))
  assert.deepEqual(p.lines().map((l) => l.visibleText()), ['bot-a → hub 보고 #42 #7 3분 전 환경 검증 환경을 고르는 중입니다.'])
})

test('AC-1: each kind of mail has its name', () => {
  const kinds: Flow['kind'][] = ['handoff', 'question', 'status', 'worker_done', 'other']
  const state = stateWith(kinds.map((kind, i) => mail(String(i), WORKER, RUN, { kind })))
  const p = open(state)
  assert.deepEqual(p.text('flow-kind'), ['위임', '질의', '보고', '완료', '기타'])
  setLanguage('en')
  p.update(state)
  assert.deepEqual(p.text('flow-kind'), ['Handoff', 'Question', 'Report', 'Done', 'Other'])
})

test('AC-1: who is not a bot is told by kind, and is no button', () => {
  const parties: Party[] = [WORKER, RUN, { kind: 'items' }, { kind: 'terminal' }, { kind: 'unknown' }]
  const state = stateWith(parties.map((party, i) => mail(String(i), party, RUN)))
  const p = open(state)
  assert.deepEqual(p.lines().map((l) => part(l, 'flow-from')), ['작업자', '지휘 편지함', '항목 알림', '터미널', '알 수 없음'])
  assert.equal(p.el.all((n) => n.tagName === 'BUTTON').length, 0)
  setLanguage('en')
  p.update(state)
  assert.deepEqual(p.lines().map((l) => part(l, 'flow-from')), ['Worker', 'Run inbox', 'Item notice', 'Terminal', 'Unknown'])
})

test('AC-1: an empty subject or first line takes no line, and mail stays in the order it came in', () => {
  const p = open(stateWith([mail('new', A, HUB, { firstLine: '' }), mail('old', B, HUB, { subject: '', itemNumbers: [] })]))
  assert.deepEqual(p.lines().map((l) => l.visibleText()), ['bot-a → hub 보고 1분 전 subject new', 'bot-b → hub 보고 1분 전 first line old'])
})

test('AC-1: the time counts on, and a clock a little behind never shows the future', () => {
  const state = stateWith([mail('1', A, HUB, { at: AT - 5 * SECOND })])
  const p = open(state)
  assert.deepEqual(p.text('row-time'), ['5초 전'])
  p.update(state, AT + 2 * MINUTE)
  assert.deepEqual(p.text('row-time'), ['2분 전'])
  p.update(state, AT - HOUR)
  assert.deepEqual(p.text('row-time'), ['지금'])
})
