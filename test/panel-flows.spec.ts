// The recent mail as drawn (docs/design.md 3.4, 10).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import { initialState, reduce, type PanelState } from '../src/panel/store.ts'
import { createFlows } from '../src/panel/views/flows.ts'
import type { Flow, NavigateTarget, Party, Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { cssRules, readRepoFile } from './guards.ts'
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
  assert.deepEqual(p.lines().map((l) => l.visibleText()), ['bot-a → hub 보고 환경 검증 환경을 고르는 중입니다. #42 #7 3분 전'])
})

test('AC-1: all there is of a mail stands in the one flex row of its line, which wraps only what does not fit', () => {
  const p = open(stateWith([mail('1', A, HUB, { subject: 'S', firstLine: 'F', itemNumbers: [42] })]))
  const [line] = p.lines()
  assert.deepEqual(line.children.map((c) => [c.tagName, c.visibleText()]), [
    ['SPAN', 'bot-a'], ['SPAN', '→'], ['SPAN', 'hub'], ['SPAN', '보고'], ['SPAN', 'S'], ['SPAN', 'F'], ['SPAN', '#42'], ['SPAN', '1분 전'],
  ])
  assert.deepEqual(line.children.map((c) => c.className), [
    'flow-from', 'flow-arrow', 'flow-to', 'badge flow-kind', 'flow-subject', 'flow-first', 'item-number', 'row-time',
  ])

  const rules = cssRules(readRepoFile('src/panel/panel.css')).map((r) => ({ ...r, selectors: r.selector.split(',').map((x) => x.trim()) }))
  const declared = (selector: string) => rules.filter((r) => r.media === null && r.selectors.includes(selector)).map((r) => r.declarations).join(';')
  assert.match(declared('.flow-mail'), /(^|;)\s*display:\s*flex\s*;/)
  assert.match(declared('.flow-mail'), /(^|;)\s*flex-wrap:\s*wrap\s*;/)
  for (const selector of ['.flow-subject', '.flow-first']) assert.match(declared(selector), /(^|;)\s*min-width:\s*0\s*;/, selector)
  const flowRules = rules.filter((r) => /\.flow-(mail|from|arrow|to|kind|subject|first)\b/.test(r.selector))
  assert.ok(flowRules.some((r) => r.selectors.includes('.flow-mail')), 'the rules of the line are found')
  const ofMail = flowRules.map((r) => r.declarations).join(';')
  assert.doesNotMatch(ofMail, /flex-direction|flex-basis|display:\s*(block|grid)|(^|;)\s*(flex|width):/, 'nothing gives a field a line of its own')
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
  assert.deepEqual(p.lines().map((l) => l.visibleText()), ['bot-a → hub 보고 subject new 1분 전', 'bot-b → hub 보고 first line old 1분 전'])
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

const toggles = (p: ReturnType<typeof open>) => p.shown('flow-run-toggle')
const subjects = (p: ReturnType<typeof open>) => p.text('flow-subject')

test('AC-2: mail one after the other from one bot to another is one folded line; pressing it unfolds and folds it', () => {
  const p = open(stateWith(['4', '3', '2', '1'].map((id) => mail(id, A, HUB))))
  const [toggle, ...others] = toggles(p)
  assert.deepEqual(others, [])
  assert.match(toggle.visibleText(), /bot-a → hub 보고 4건/)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(p.lines(), [])

  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(subjects(p), ['subject 4', 'subject 3', 'subject 2', 'subject 1'])
  const list = p.el.all((n) => n.id !== '' && n.id === toggle.getAttribute('aria-controls'))
  assert.deepEqual(list.map((n) => n.byClass('flow-mail').length), [4])

  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(p.lines(), [])
})

test('AC-2: a folded line is one button, with the names of the bots as text in it', () => {
  const p = open(stateWith([mail('2', A, HUB), mail('1', A, HUB)]))
  const pressable = () => p.el.all((n) => n.tagName === 'BUTTON' && n.shown())
  assert.deepEqual(pressable(), toggles(p))
  assert.deepEqual(toggles(p)[0].all((n) => n.tagName === 'BUTTON'), toggles(p))
})

test('AC-2: mail of several kinds is counted as mail, in the language of the screen', () => {
  const state = stateWith([mail('2', A, HUB, { kind: 'question' }), mail('1', A, HUB, { kind: 'status' }), mail('0', HUB, B, { kind: 'handoff' }), mail('-', HUB, B, { kind: 'handoff' })])
  const p = open(state)
  const labels = () => toggles(p).map((n) => n.accessibleName())
  assert.deepEqual(labels(), ['bot-a → hub 메일 2건', 'hub → bot-b 위임 2건'])
  setLanguage('en')
  p.update(state)
  assert.deepEqual(labels(), ['bot-a → hub: Mail × 2', 'hub → bot-b: Handoff × 2'])
})

test('AC-2: only the same two bots in the same direction, with nothing between, are folded', () => {
  const p = open(stateWith([
    mail('a', A, HUB), mail('b', HUB, A), mail('c', A, HUB), mail('d', B, HUB), mail('e', A, B), mail('f', A, HUB),
  ]))
  assert.deepEqual(toggles(p), [])
  assert.equal(p.lines().length, 6)
})

test('AC-2: mail with someone who is not a bot is never folded', () => {
  const p = open(stateWith([
    mail('a', WORKER, RUN), mail('b', WORKER, RUN), mail('c', A, RUN), mail('d', A, RUN), mail('e', WORKER, A), mail('f', WORKER, A),
  ]))
  assert.deepEqual(toggles(p), [])
  assert.equal(p.lines().length, 6)
})

test('AC-2: each run is folded and unfolded on its own, among lines of their own', () => {
  const p = open(stateWith([mail('4', A, HUB), mail('3', A, HUB), mail('x', WORKER, RUN), mail('2', A, HUB), mail('1', A, HUB)]))
  toggles(p)[1].click()
  assert.deepEqual(subjects(p), ['subject x', 'subject 2', 'subject 1'])
  assert.notEqual(toggles(p)[0].getAttribute('aria-controls'), toggles(p)[1].getAttribute('aria-controls'))
})

test('AC-2: a run stays unfolded, its button the same element, while newer mail joins it and time goes by', () => {
  const p = open(stateWith([mail('2', A, HUB), mail('1', A, HUB)]))
  const [toggle] = toggles(p)
  toggle.click()
  toggle.focus()
  p.update(stateWith([mail('4', B, HUB), mail('3', A, HUB), mail('2', A, HUB), mail('1', A, HUB)]), AT + 5 * MINUTE)
  assert.equal(toggles(p)[0], toggle)
  assert.equal(p.document.activeElement, toggle)
  assert.match(toggle.visibleText(), /bot-a → hub 보고 3건/)
  assert.deepEqual(subjects(p), ['subject 4', 'subject 3', 'subject 2', 'subject 1'])
  assert.deepEqual(p.text('row-time'), ['6분 전', '6분 전', '6분 전', '6분 전'])
})

test('AC-2: a run that went away comes back folded', () => {
  const run = stateWith([mail('2', A, HUB), mail('1', A, HUB)])
  const p = open(run)
  toggles(p)[0].click()
  p.update(stateWith([mail('9', WORKER, RUN)]))
  p.update(run)
  assert.deepEqual(toggles(p).map((n) => n.getAttribute('aria-expanded')), ['false'])
  assert.deepEqual(p.lines(), [])
})

const partyButtons = (p: ReturnType<typeof open>) => p.lines().flatMap((l) => l.all((n) => n.tagName === 'BUTTON'))

test('AC-3: pressing the name of a bot goes to that bot, also in an unfolded run', () => {
  const p = open(stateWith([mail('3', A, WORKER), mail('2', HUB, B), mail('1', HUB, B)]))
  p.lines()[0].onlyButton('bot-a').click()
  assert.deepEqual(p.moves, [A])
  toggles(p)[0].click()
  assert.deepEqual(p.moves, [A], 'unfolding goes nowhere')
  const oldest = p.lines()[2]
  oldest.onlyButton('hub').click()
  oldest.onlyButton('bot-b').click()
  assert.deepEqual(p.moves, [A, HUB, B])
})

test('AC-3: a bot without a home workspace, or not in the snapshot, cannot be gone to, and why is told', () => {
  const gone: Party = { kind: 'bot', botId: '00000000-0000-4000-8000-0000000fffff' }
  const bots = demo.bots.map((b) => (b.name === 'bot-a' ? { ...b, home: false } : b))
  const p = open(stateWith([mail('1', A, gone), mail('0', A, HUB)], { bots }))
  const buttons = partyButtons(p)
  assert.deepEqual(buttons.map((b) => [b.accessibleName(), b.disabled]), [['bot-a', true], ['알 수 없는 봇', true], ['bot-a', true], ['hub', false]])
  assert.deepEqual(buttons.map((b) => b.getAttribute('title')), [
    '이 봇의 홈 작업공간을 찾지 못했습니다', '이 봇의 홈 작업공간을 찾지 못했습니다', '이 봇의 홈 작업공간을 찾지 못했습니다', '봇으로 이동',
  ])
  for (const b of buttons) b.click()
  assert.deepEqual(p.moves, [HUB])
})

test('AC-3: a bot whose home was found, or an address that turned out to be a bot, can be gone to from then on', () => {
  const bots = demo.bots.map((b) => ({ ...b, home: false }))
  const p = open(stateWith([mail('1', A, { kind: 'unknown' })], { bots }))
  p.update(stateWith([mail('1', A, HUB)]))
  for (const b of partyButtons(p)) b.click()
  assert.deepEqual(p.moves, [A, HUB])
  p.update(stateWith([mail('1', WORKER, HUB)]))
  assert.deepEqual(partyButtons(p).map((b) => b.accessibleName()), ['hub'])
  assert.match(p.lines()[0].visibleText(), /^작업자 → hub/)
})

test('AC-3: the name stays the same element while time goes by and other mail comes, so focus stays', () => {
  const p = open(stateWith([mail('1', A, HUB)]))
  const [from] = partyButtons(p)
  from.focus()
  p.update(stateWith([mail('2', WORKER, RUN), mail('1', A, HUB)]), AT + MINUTE)
  assert.equal(partyButtons(p)[0], from)
  assert.equal(p.document.activeElement, from)
})

const many = (kind: Flow['kind'], count: number, at: number) =>
  Array.from({ length: count }, (_, i) => mail(`${kind}-${at}-${i}`, WORKER, RUN, { kind, at }))
const summary = (p: ReturnType<typeof open>) => p.text('flow-summary').join('|')

test('AC-4: the line above counts the mail of the last hour by kind, with a zero for what there was none of', () => {
  const flows = [...many('handoff', 5, AT), ...many('question', 2, AT - MINUTE), ...many('status', 14, AT - 30 * MINUTE)]
  const p = open(stateWith(flows))
  assert.equal(summary(p), '지난 1시간: 위임 5 · 질의 2 · 보고 14 · 완료 0')
  setLanguage('en')
  p.update(stateWith(flows))
  assert.equal(summary(p), 'Last hour: 5 handoffs · 2 questions · 14 reports · 0 done')
})

test('AC-4: other mail is counted after them, only when there was some', () => {
  const p = open(stateWith([...many('worker_done', 3, AT), ...many('other', 2, AT)]))
  assert.equal(summary(p), '지난 1시간: 위임 0 · 질의 0 · 보고 0 · 완료 3 · 기타 2')
  p.update(stateWith(many('other', 1, AT)))
  assert.equal(summary(p), '지난 1시간: 위임 0 · 질의 0 · 보고 0 · 완료 0 · 기타 1')
  setLanguage('en')
  p.update(stateWith(many('other', 1, AT)))
  assert.equal(summary(p), 'Last hour: 0 handoffs · 0 questions · 0 reports · 0 done · 1 other')
})

test('AC-4: mail leaves the count as it gets older than an hour, and a clock a little behind keeps mail in it', () => {
  const state = stateWith([...many('status', 1, AT), ...many('handoff', 1, AT - 10 * MINUTE)])
  const p = open(state, AT - 5 * SECOND)
  assert.equal(summary(p), '지난 1시간: 위임 1 · 질의 0 · 보고 1 · 완료 0')
  p.update(state, AT + 50 * MINUTE)
  assert.equal(summary(p), '지난 1시간: 위임 1 · 질의 0 · 보고 1 · 완료 0')
  p.update(state, AT + 50 * MINUTE + 1)
  assert.equal(summary(p), '지난 1시간: 위임 0 · 질의 0 · 보고 1 · 완료 0')
  p.update(state, AT + HOUR + 1)
  assert.equal(summary(p), '지난 1시간: 오간 메일 없음')
  assert.equal(p.lines().length, 2, 'older mail stays in the list')
  setLanguage('en')
  p.update(state, AT + HOUR + 1)
  assert.equal(summary(p), 'Last hour: no messages')
})

test('AC-4: the line below says how much mail this is about, folded or not', () => {
  const flows = [...many('status', 3, AT), mail('2', A, HUB), mail('1', A, HUB)]
  const p = open(stateWith(flows))
  assert.deepEqual(p.text('flow-basis'), ['최근 5건 기준'])
  setLanguage('en')
  p.update(stateWith(flows))
  assert.deepEqual(p.text('flow-basis'), ['Based on the last 5 messages'])
})

test('AC-4: without any mail it says so, and has no line about how much', () => {
  const p = open(stateWith([]))
  assert.equal(p.el.visibleText(), '지난 1시간: 오간 메일 없음 최근에 오간 메일이 없습니다')
  p.update(stateWith([mail('1', A, HUB)]))
  assert.doesNotMatch(p.el.visibleText(), /오간 메일이 없습니다/)
})

test('AC-4: mail left out of the snapshot for its size is told, only then', () => {
  const cut = { truncated: { ...demo.truncated, flows: true } }
  const flows = [mail('1', A, HUB)]
  const p = open(stateWith(flows, cut))
  assert.equal(p.text('flow-basis').join(' '), '최근 1건 기준')
  assert.deepEqual(p.text('flow-omitted'), ['스냅숏 크기 제한으로 메일 일부가 생략되었습니다'])
  p.update(stateWith([], cut))
  assert.deepEqual(p.text('flow-omitted'), ['스냅숏 크기 제한으로 메일 일부가 생략되었습니다'])
  p.update(stateWith(flows))
  assert.deepEqual(p.text('flow-omitted'), [])
})

test('AC-4: nothing is made up before the first snapshot', () => {
  const p = open(initialState())
  assert.equal(p.el.visibleText(), '아직 읽은 것이 없습니다')
})
