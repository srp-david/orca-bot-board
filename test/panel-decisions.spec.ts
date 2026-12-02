// The decisions screen as drawn (docs/design.md 3.2, 8.4, 10; ADR 0001 F14).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import type { RawBotItemShow } from '../src/model/guards.ts'
import { itemHistoryOf } from '../src/model/history.ts'
import { build } from '../src/model/snapshot.ts'
import { initialState, reduce } from '../src/panel/store.ts'
import { createDecisions } from '../src/panel/views/decisions.ts'
import type { Bot, Item, ItemHistoryAnswer, NavigateTarget, Signal, Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { cssRules, readRepoFile } from './guards.ts'
import { FakeDocument, asDocument, asFake, type FakeElement } from './panel-fakes.ts'
import { HOUR, MINUTE } from './schedule-fakes.ts'
import { expectedPath, loadRaw } from './snapshot-fixtures.ts'

afterEach(() => setLanguage('ko'))

const hub = JSON.parse(readFileSync(expectedPath('hub'), 'utf8')) as Snapshot
const AT = hub.builtAt
const [HUB, BOT_A] = hub.bots as [Bot, Bot]

const NOTHING_CUT: Snapshot['truncated'] = { items: false, flows: false, agents: false, automations: false, questions: false }

const item = (uid: string, change: Partial<Item> = {}): Item => ({
  uid, number: 1, botId: HUB.id, title: `title of ${uid}`, status: 'needs_you', chat: { id: '', kind: 'chat', title: '' }, madeByBotId: null,
  question: null, wait: null, links: [], lastActivityAt: AT - MINUTE, createdAt: AT - HOUR, related: [], ...change,
})

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

type HistoryCall = { botId: string; number: number; answer(answer: Partial<ItemHistoryAnswer>): Promise<void>; fail(): Promise<void> }

function decisions() {
  const document = new FakeDocument()
  const asked: HistoryCall[] = []
  const went: NavigateTarget[] = []
  const pictures = new Map<string, string | null>()
  const env = { now: AT, how: 'workspace' as 'workspace' | 'none' | Error }
  const view = createDecisions(asDocument(document), {
    now: () => env.now,
    requestHistory: (botId, number) => {
      const { promise, resolve, reject } = Promise.withResolvers<ItemHistoryAnswer>()
      asked.push({
        botId, number,
        answer: (answer) => {
          resolve({ events: [], more: false, ...answer })
          return settle()
        },
        fail: () => {
          reject(new Error('unavailable'))
          return settle()
        },
      })
      return promise
    },
    navigate: async (target) => {
      went.push(target)
      if (env.how instanceof Error) throw env.how
      return { how: env.how }
    },
    avatars: pictures,
  })
  const el = asFake(view.el)
  document.body.append(el)
  let state = initialState()
  const draw = (now = env.now) => {
    env.now = now
    view.update(state, now)
  }
  return {
    document, el, asked, went, pictures, env, draw,
    show(change: Partial<Snapshot>, now = env.now) {
      state = reduce(state, { type: 'snapshot.received', snapshot: { ...hub, truncated: NOTHING_CUT, ...change }, at: now })
      draw(now)
    },
    zone: (name: 'needs' | 'waiting' | 'signals') => el.byClass(`zone-${name}`)[0]!,
    cards: () => el.byClass('decision-card'),
    card: () => {
      const cards = el.byClass('decision-card')
      assert.equal(cards.length, 1)
      return cards[0]!
    },
  }
}

const questionsShown = (el: FakeElement) => el.byClass('decision-question').map((e) => e.visibleText())

test('AC-1: what needs an answer, what waits and what looks wrong are three zones, each with its own title', () => {
  const view = decisions()
  view.show({ signals: [{ kind: 'long-waiting', botId: HUB.id, since: AT - HOUR }] })
  const headings = (['needs', 'waiting', 'signals'] as const).map((name) => {
    const zone = view.zone(name)
    const heading = zone.all((el) => el.tagName === 'H2')
    assert.equal(heading.length, 1)
    assert.equal(zone.getAttribute('aria-labelledby'), heading[0]!.id)
    assert.notEqual(heading[0]!.id, '')
    return heading[0]!.accessibleName()
  })
  assert.deepEqual(headings, ['지금 답이 필요함', '기다리는 중 1건', '이상 신호'])
  assert.equal(view.zone('needs').byClass('decision-card').length, 4)
  assert.match(view.zone('needs').visibleText(), /답이 필요한 항목 4건/)
  assert.equal(view.zone('waiting').byClass('decision-card').length, 0)
})

test('AC-1: needs_you goes longest waiting first whichever bot it is of, ties by uid', () => {
  const view = decisions()
  view.show({
    items: [
      item('c', { botId: HUB.id, lastActivityAt: AT - MINUTE }),
      item('b', { botId: BOT_A.id, lastActivityAt: AT - HOUR }),
      item('e', { botId: BOT_A.id, lastActivityAt: AT - 2 * HOUR }),
      item('a', { botId: HUB.id, lastActivityAt: AT - HOUR }),
      item('d', { status: 'in_progress', lastActivityAt: AT - 9 * HOUR }),
    ],
  })
  assert.deepEqual(questionsShown(view.el), ['title of e', 'title of a', 'title of b', 'title of c'])
})

test('AC-1: nothing needing an answer says so, and nothing read yet says that', () => {
  const view = decisions()
  view.draw()
  assert.match(view.el.visibleText(), /아직 읽은 것이 없습니다/)
  assert.equal(view.zone('waiting').shown(), false)
  view.show({ items: [], signals: [] })
  assert.match(view.zone('needs').visibleText(), /지금 답이 필요한 항목이 없습니다/)
  assert.equal(view.cards().length, 0)
  assert.equal(view.zone('signals').shown(), false)
})

const waiting = (uid: string, change: Partial<Item> = {}) => item(uid, { status: 'waiting', ...change })

test('AC-1: waiting is folded at first; opened, each row tells the reason and how long, longest first', () => {
  const view = decisions()
  view.show({
    items: [
      waiting('w2', { number: 12, botId: BOT_A.id, title: 'second', wait: { text: 'for the review', at: AT - 20 * MINUTE }, lastActivityAt: AT - HOUR }),
      waiting('w1', { number: 11, title: 'first', wait: null, lastActivityAt: AT - 2 * HOUR }),
      waiting('w3', { number: 13, title: 'third', wait: { text: 'for a worker', at: AT - 3 * MINUTE }, lastActivityAt: AT - HOUR }),
    ],
  })
  const toggle = view.el.onlyButton('기다리는 중 3건')
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.doesNotMatch(view.el.visibleText(), /for the review/)
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  const list = view.zone('waiting').all((el) => el.id !== '' && el.id === toggle.getAttribute('aria-controls'))[0]!
  assert.deepEqual(list.byClass('row').map((row) => row.visibleText()), [
    'hub #11 first 2시간째 기다림 기다리는 이유가 적혀 있지 않습니다',
    'bot-a #12 second 20분째 기다림 for the review',
    'hub #13 third 3분째 기다림 for a worker',
  ])
  view.draw(AT + MINUTE)
  assert.match(list.visibleText(), /21분째 기다림/)
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.doesNotMatch(view.el.visibleText(), /for the review/)
})

test('AC-1: the waiting zone stays open over a new snapshot', () => {
  const view = decisions()
  view.show({ items: [waiting('w1')] })
  view.el.onlyButton('기다리는 중 1건').click()
  view.show({ items: [waiting('w1'), waiting('w2', { wait: { text: 'new one', at: AT } })] })
  assert.match(view.zone('waiting').visibleText(), /new one/)
})

test('AC-1: a signal tells what kind it is, what it is about and since when, as a guess', () => {
  const view = decisions()
  const [first] = hub.items as [Item]
  view.show({
    signals: [
      { kind: 'orphan-in-progress', botId: first.botId, itemUid: first.uid, since: AT - 2 * HOUR },
      { kind: 'failed-automation', botId: null, automationId: 'auto-1', since: AT - 5 * MINUTE },
      { kind: 'blocked-agent', botId: HUB.id, agentKey: 'gone', since: AT - MINUTE },
    ],
    automations: [{ id: 'auto-1', name: 'nightly', botId: null, enabled: true, nextRunAt: null, lastRunAt: null, lastRun: 'failed' }],
  })
  assert.deepEqual(view.zone('signals').byClass('row').map((row) => row.visibleText()), [
    '작업자 없는 진행 중 hub 2시간째 #1 배포 창 일정 확정',
    '실패한 자동화 5분째 nightly',
    '막힌 에이전트 hub 1분째',
  ])
  assert.match(view.zone('signals').visibleText(), /추정/)
})

test('a card stays the same element while its item stays, so focus and what was opened stay', () => {
  const view = decisions()
  view.show({ items: [item('a', { lastActivityAt: AT - 3 * HOUR }), item('b', { lastActivityAt: AT - 2 * HOUR })] })
  const [a, b] = view.cards()
  view.show({ items: [item('b', { title: 'renamed', lastActivityAt: AT - 2 * HOUR }), item('c')] })
  assert.equal(view.cards()[0], b)
  assert.equal(view.cards().length, 2)
  assert.ok(!view.cards().includes(a!))
  assert.deepEqual(questionsShown(view.el), ['renamed', 'title of c'])
})

test('every text follows the language', () => {
  const view = decisions()
  view.show({ signals: [{ kind: 'long-waiting', botId: HUB.id, since: AT - HOUR }], items: [item('a'), waiting('w')] })
  view.el.onlyButton('기다리는 중 1건').click()
  setLanguage('en')
  view.draw()
  assert.doesNotMatch(view.el.visibleText(), /[가-힣]/)
  const attributes = view.el.all(() => true).flatMap((el) => ['aria-label', 'title'].map((name) => el.getAttribute(name) ?? ''))
  assert.doesNotMatch(attributes.join(' '), /[가-힣]/)
})

type Question = NonNullable<Item['question']>
type Reply = Question['decisions'][number]['replies'][number]

const question = (change: Partial<Question> = {}): Question => ({
  eventId: 'ev-1', text: 'the whole question', gist: 'the gist', decisions: [], ...change,
})
const reply = (label: string, change: Partial<Reply> = {}): Reply => ({ label, recommended: false, ...change })

const THREE = question({
  text: 'context line\nwhen?\nwhere?\nhow?',
  decisions: [
    { question: 'when?', replies: [reply('tonight', { recommended: true, detail: 'least traffic' }), reply('tomorrow', { detail: 'all there' })], multi: false },
    { question: 'where?', replies: [reply('staging'), reply('canary', { recommended: true, detail: 'some traffic' })], multi: true },
    { question: 'how?', replies: [], multi: false },
  ],
})

const choices = (el: FakeElement) => el.byClass('decision-choice').filter((c) => c.shown()).map((c) => c.visibleText())

test('a card tells the bot, the item number, its chat and how long it waits', () => {
  const view = decisions()
  view.show({ items: [item('a', { number: 42, chat: { id: 'c', kind: 'chat', title: 'deploy chat' }, lastActivityAt: AT - 35 * MINUTE })] })
  assert.equal(view.card().byClass('decision-head')[0]!.visibleText(), 'H hub #42 deploy chat 35분째 기다림')
  view.draw(AT + 2 * HOUR)
  assert.match(view.card().byClass('decision-head')[0]!.visibleText(), /2시간째 기다림$/)
  view.show({ items: [item('a', { lastActivityAt: AT + HOUR * 9 })] })
  assert.match(view.card().byClass('decision-head')[0]!.visibleText(), /0초째 기다림$/, 'a clock a little behind never shows the future')
})

test('AC-2: several questions show the first as 1/N with its choices; the whole view shows all, with no request', () => {
  const view = decisions()
  view.show({ items: [item('a', { question: THREE })] })
  const card = view.card()
  assert.equal(card.byClass('decision-count')[0]!.visibleText(), '1/3')
  assert.deepEqual(questionsShown(card), ['when?'])
  assert.deepEqual(choices(card), ['tonight ★ 추천', 'tomorrow'])
  assert.doesNotMatch(card.visibleText(), /where\?|least traffic|context line/)

  const toggle = card.onlyButton('전문 보기')
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  const full = card.all((el) => el.id !== '' && el.id === toggle.getAttribute('aria-controls'))[0]!
  assert.equal(full.byClass('question-text')[0]!.visibleText(), THREE.text)
  assert.deepEqual(full.byClass('full-question').map((q) => q.visibleText()), ['1/3 when?', '2/3 where? 여러 개 고를 수 있음', '3/3 how?'])
  assert.deepEqual(choices(full), ['tonight ★ 추천', 'tomorrow', 'staging', 'canary ★ 추천'])
  assert.deepEqual(full.byClass('choice-detail').map((d) => d.visibleText()), ['least traffic', 'all there', 'some traffic'])
  assert.deepEqual(view.asked, [])
  assert.deepEqual(view.went, [])
  toggle.click()
  assert.doesNotMatch(card.visibleText(), /where\?|least traffic/)
})

test('AC-2: one question has no 1/N, and what can be chosen several at once says so', () => {
  const view = decisions()
  const [, where] = THREE.decisions as [unknown, Question['decisions'][number]]
  view.show({ items: [item('a', { question: question({ decisions: [where] }) })] })
  assert.equal(view.card().byClass('decision-count')[0]!.shown(), false)
  assert.match(view.card().visibleText(), /여러 개 고를 수 있음/)
  view.card().onlyButton('전문 보기').click()
  assert.deepEqual(view.card().byClass('full-question').map((q) => q.visibleText()), ['where? 여러 개 고를 수 있음'])
})

test('a question without decisions shows its gist, or the first line of its text', () => {
  const view = decisions()
  view.show({ items: [item('a', { question: question() })] })
  assert.deepEqual(questionsShown(view.el), ['the gist'])
  view.show({ items: [item('a', { question: question({ gist: ' ', text: '\r\n \n first line\nsecond' }) })] })
  assert.deepEqual(questionsShown(view.el), ['first line'])
  assert.equal(view.card().onlyButton('전문 보기').getAttribute('aria-expanded'), 'false')
  view.show({ items: [item('a', { question: question({ gist: '', text: '' }) })] })
  assert.deepEqual(questionsShown(view.el), ['title of a'])
})

test('an item with no question shows its title, no choices and nothing to open as a whole', () => {
  const view = decisions()
  view.show({ items: [item('a')] })
  assert.deepEqual(questionsShown(view.el), ['title of a'])
  assert.deepEqual(choices(view.el), [])
  assert.equal(view.el.buttons('전문 보기').length, 0)
})

test('AC-3: a choice is text only: nothing to press, nothing to focus, nothing that listens', () => {
  const view = decisions()
  view.show({ items: [item('a', { question: THREE })] })
  view.card().onlyButton('전문 보기').click()
  const all = view.card().byClass('decision-choice').flatMap((choice) => choice.all(() => true))
  assert.ok(all.length >= 6)
  for (const el of all) {
    assert.equal(el.tagName, 'SPAN')
    assert.equal(el.listens(), false)
    for (const name of ['role', 'tabindex', 'href', 'onclick']) assert.equal(el.getAttribute(name), null, name)
  }
  for (const choice of view.card().byClass('decision-choice')) {
    for (let up = choice.parent; up !== null && up !== view.card(); up = up.parent) {
      assert.ok(!['BUTTON', 'A', 'LABEL'].includes(up.tagName), up.tagName)
      assert.equal(up.listens(), false)
    }
  }
})

test('what was opened stays open over a new snapshot, and a text already drawn is not written again', () => {
  const view = decisions()
  view.show({ items: [item('a', { question: THREE })] })
  view.card().onlyButton('전문 보기').click()
  const drawn = view.card().byClass('question-text')[0]
  view.show({ items: [item('a', { question: structuredClone(THREE) })] })
  assert.equal(view.card().onlyButton('전문 보기').getAttribute('aria-expanded'), 'true')
  assert.equal(view.card().byClass('question-text')[0], drawn)
  view.show({ items: [item('a', { question: { ...THREE, eventId: 'ev-2', text: 'a new question' } })] })
  assert.equal(view.card().byClass('question-text')[0]!.visibleText(), 'a new question')
})

const cutAt = (max: number) => `${'가'.repeat(max - 1)}…`
const cutBadge = (card: FakeElement) => card.byClass('question-cut').filter((b) => b.shown()).map((b) => b.visibleText())
const fullNote = (card: FakeElement) => {
  const toggle = card.onlyButton('전문 보기')
  if (toggle.getAttribute('aria-expanded') === 'false') toggle.click()
  return card.byClass('cut-note').filter((n) => n.shown()).map((n) => n.visibleText())
}

test('AC-5: a question cut at 4000 code points is marked, and one just as long that was not cut is not', () => {
  const view = decisions()
  view.show({ items: [item('a', { question: question({ text: cutAt(4000) }) })] })
  assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
  assert.deepEqual(fullNote(view.card()), ['4000자까지만 보여 줍니다. 나머지는 Orca의 항목 화면에서 볼 수 있습니다.'])
  view.show({ items: [item('a', { question: question({ text: '🦊'.repeat(3999) + '…' }) })] })
  assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'], 'counted in code points')
  for (const text of ['가'.repeat(4000), cutAt(3999), cutAt(400), '…']) {
    view.show({ items: [item('a', { question: question({ text }) })] })
    assert.deepEqual(cutBadge(view.card()), [], String(text.length))
    assert.deepEqual(fullNote(view.card()), [])
  }
})

test('AC-5: with truncated.questions, a question cut to 400 code points is marked, and any other is not', () => {
  const view = decisions()
  const truncated = { ...NOTHING_CUT, questions: true }
  view.show({ truncated, items: [item('a', { question: question({ text: cutAt(400) }) })] })
  assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
  assert.deepEqual(fullNote(view.card()), ['자료가 커서 400자로 줄였습니다. 지난 대화 보기를 누르면 전문을 읽습니다.'])
  for (const text of ['가'.repeat(400), cutAt(399), 'short']) {
    view.show({ truncated, items: [item('a', { question: question({ text }) })] })
    assert.deepEqual(cutBadge(view.card()), [], String(text.length))
  }
  view.show({ truncated, items: [item('a', { question: question({ text: cutAt(4000) }) })] })
  assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
})

const PAST = '지난 대화 보기'
const withQuestion = (change: Partial<Question> = {}) => [item('a', { number: 42, question: question(change) })]
const pastOf = (card: FakeElement) => {
  const id = card.onlyButton(PAST).getAttribute('aria-controls')
  return card.all((el) => el.id !== '' && el.id === id)[0]!
}

test('AC-4: nothing is asked before past messages are opened, whatever else is done', async () => {
  const view = decisions()
  view.show({ items: withQuestion() })
  view.card().onlyButton('전문 보기').click()
  for (let i = 1; i < 5; i++) view.show({ items: withQuestion() }, AT + i * MINUTE)
  await settle()
  assert.deepEqual(view.asked, [])
  assert.equal(view.card().onlyButton(PAST).getAttribute('aria-expanded'), 'false')
})

test('AC-4: opening asks once for that one item, and shows what was said, oldest first', async () => {
  const view = decisions()
  view.show({ items: [...withQuestion(), item('b', { number: 43 })] })
  const [card, other] = view.cards() as [FakeElement, FakeElement]
  card.onlyButton(PAST).click()
  assert.deepEqual(view.asked.map((a) => [a.botId, a.number]), [[HUB.id, 42]])
  assert.match(pastOf(card).visibleText(), /읽는 중/)
  await view.asked[0]!.answer({
    events: [
      { id: 'e1', at: AT - HOUR, kind: 'made', actor: 'hub', text: 'made it' },
      { id: 'e2', at: AT - 3 * MINUTE, kind: 'status', actor: 'user', text: 'go on', truncated: true },
      { id: 'e3', at: AT - MINUTE, kind: 'comment', actor: 'unknown', text: '' },
      { id: 'e4', at: AT - MINUTE, kind: 'some-new-kind', actor: 'some-new-actor', text: 'x' },
    ],
  })
  assert.deepEqual(pastOf(card).byClass('row').map((row) => row.visibleText()), [
    'hub 만듦 1시간 전 made it',
    '사용자 상태 3분 전 go on 글이 잘림',
    '알 수 없음 댓글 1분 전',
    'some-new-actor some-new-kind 1분 전 x',
  ])
  assert.doesNotMatch(pastOf(card).visibleText(), /더 있|읽는 중/)
  assert.equal(other.onlyButton(PAST).getAttribute('aria-expanded'), 'false')
  view.draw(AT + MINUTE)
  assert.match(pastOf(card).visibleText(), /4분 전 go on/)
})

test('AC-4: closing and opening again, or a new snapshot, asks nothing more', async () => {
  const view = decisions()
  view.show({ items: withQuestion() })
  const toggle = view.card().onlyButton(PAST)
  toggle.click()
  toggle.click()
  toggle.click()
  assert.equal(view.asked.length, 1, 'while it is read')
  await view.asked[0]!.answer({ events: [{ id: 'e1', at: AT, kind: 'made', actor: 'hub', text: 'made it' }], more: true })
  assert.match(pastOf(view.card()).visibleText(), /이전 대화가 더 있습니다/)
  toggle.click()
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.doesNotMatch(view.card().visibleText(), /made it/)
  view.show({ items: withQuestion({ text: 'same question, read again' }) })
  toggle.click()
  assert.match(pastOf(view.card()).visibleText(), /made it/)
  assert.equal(view.asked.length, 1)
})

const historyOf = (text: string) => ({ events: [{ id: 'e1', at: AT, kind: 'made', actor: 'hub', text }] })
const isOpen = (card: FakeElement) => card.onlyButton(PAST).getAttribute('aria-expanded') === 'true'

test('AC-4: an item that went away and came back starts closed, and is read again when opened', async () => {
  const view = decisions()
  view.show({ items: withQuestion() })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer(historyOf('before it went'))
  view.show({ items: [] })
  view.show({ items: withQuestion() })
  assert.equal(isOpen(view.card()), false)
  assert.doesNotMatch(view.card().visibleText(), /before it went/)
  view.card().onlyButton(PAST).click()
  assert.equal(view.asked.length, 2)
  assert.doesNotMatch(view.card().visibleText(), /before it went/)
  await view.asked[1]!.answer(historyOf('after it came back'))
  assert.match(pastOf(view.card()).visibleText(), /after it came back/)
})

for (const [first, then] of [[null, question({ eventId: 'ev-2' })], [question({ eventId: 'ev-1' }), null], [question({ eventId: 'ev-1' }), question({ eventId: 'ev-2' })]] as const) {
  const name = [first, then, first].map((q) => q?.eventId ?? 'no question').join(', ')
  const showing = (view: ReturnType<typeof decisions>, q: Question | null) => view.show({ items: [item('a', { number: 42, question: q })] })

  test(`AC-4: ${name}: the last starts closed and is read again when opened`, async () => {
    const view = decisions()
    showing(view, first)
    view.card().onlyButton(PAST).click()
    await view.asked[0]!.answer(historyOf('first visit'))
    assert.match(pastOf(view.card()).visibleText(), /first visit/)
    showing(view, then)
    showing(view, first)
    assert.equal(isOpen(view.card()), false)
    assert.doesNotMatch(view.card().visibleText(), /first visit/)
    assert.equal(view.asked.length, 1)
    view.card().onlyButton(PAST).click()
    assert.equal(view.asked.length, 2)
    await view.asked[1]!.answer(historyOf('latest visit'))
    assert.match(pastOf(view.card()).visibleText(), /latest visit/)
    assert.doesNotMatch(view.card().visibleText(), /first visit/)
  })

  test(`AC-4: ${name}: an answer asked for before comes too late to show, opened again or not`, async () => {
    for (const late of ['answer', 'fail'] as const) {
      const view = decisions()
      showing(view, first)
      view.card().onlyButton(PAST).click()
      showing(view, then)
      showing(view, first)
      view.card().onlyButton(PAST).click()
      assert.equal(view.asked.length, 2)
      await (late === 'fail' ? view.asked[0]!.fail() : view.asked[0]!.answer(historyOf('too late')))
      assert.match(pastOf(view.card()).visibleText(), /읽는 중/)
      await view.asked[1]!.answer(historyOf('latest visit'))
      assert.match(pastOf(view.card()).visibleText(), /latest visit/)
    }
    const closed = decisions()
    showing(closed, first)
    closed.card().onlyButton(PAST).click()
    showing(closed, then)
    showing(closed, first)
    await closed.asked[0]!.answer(historyOf('too late'))
    closed.card().onlyButton(PAST).click()
    assert.match(pastOf(closed.card()).visibleText(), /읽는 중/)
    assert.equal(closed.asked.length, 2)
  })
}

test('AC-4: an answer that comes after its item went away does not show when the item comes back', async () => {
  const view = decisions()
  view.show({ items: withQuestion() })
  view.card().onlyButton(PAST).click()
  view.show({ items: [] })
  await view.asked[0]!.answer(historyOf('too late'))
  view.show({ items: withQuestion() })
  assert.equal(isOpen(view.card()), false)
  view.card().onlyButton(PAST).click()
  assert.match(pastOf(view.card()).visibleText(), /읽는 중/)
  assert.equal(view.asked.length, 2)
})

test('AC-4: a change of one item drops nothing of another', async () => {
  const view = decisions()
  const other = item('b', { number: 43, lastActivityAt: AT })
  view.show({ items: [...withQuestion({ eventId: 'ev-1' }), other] })
  for (const card of view.cards()) card.onlyButton(PAST).click()
  await view.asked[1]!.answer(historyOf('of the other'))
  view.show({ items: [...withQuestion({ eventId: 'ev-2' }), other] })
  assert.deepEqual(view.cards().map(isOpen), [false, true])
  assert.match(pastOf(view.cards()[1]!).visibleText(), /of the other/)
  assert.equal(view.asked.length, 2)
})

test('AC-4: a new question drops what was read of the old one, and asks only when opened again', async () => {
  const view = decisions()
  view.show({ items: withQuestion({ eventId: 'ev-1' }) })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer({ events: [{ id: 'e1', at: AT, kind: 'made', actor: 'hub', text: 'old one' }] })
  view.show({ items: withQuestion({ eventId: 'ev-2' }) })
  assert.doesNotMatch(view.card().visibleText(), /old one/)
  assert.equal(view.card().onlyButton(PAST).getAttribute('aria-expanded'), 'false')
  assert.equal(view.asked.length, 1)
  view.card().onlyButton(PAST).click()
  assert.equal(view.asked.length, 2)
  await view.asked[1]!.answer({ events: [{ id: 'e2', at: AT, kind: 'made', actor: 'hub', text: 'new one' }] })
  assert.match(pastOf(view.card()).visibleText(), /new one/)
})

test('AC-4: an answer about the old question that comes late does not show under the new one', async () => {
  const view = decisions()
  view.show({ items: withQuestion({ eventId: 'ev-1' }) })
  view.card().onlyButton(PAST).click()
  view.show({ items: withQuestion({ eventId: 'ev-2' }) })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer({ events: [{ id: 'e1', at: AT, kind: 'made', actor: 'hub', text: 'old one' }] })
  assert.doesNotMatch(view.card().visibleText(), /old one/)
  assert.match(pastOf(view.card()).visibleText(), /읽는 중/)
})

test('AC-4: a read that fails says so and can be tried again; opening again does not ask by itself', async () => {
  const view = decisions()
  view.show({ items: withQuestion() })
  const toggle = view.card().onlyButton(PAST)
  toggle.click()
  await view.asked[0]!.fail()
  assert.match(pastOf(view.card()).visibleText(), /지난 대화를 읽지 못했습니다/)
  toggle.click()
  toggle.click()
  assert.equal(view.asked.length, 1)
  view.card().onlyButton('다시 시도').click()
  assert.equal(view.asked.length, 2)
  assert.match(pastOf(view.card()).visibleText(), /읽는 중/)
  await view.asked[1]!.answer({})
  assert.match(pastOf(view.card()).visibleText(), /지난 대화가 없습니다/)
  assert.equal(view.card().buttons('다시 시도').length, 0)
})

test('AC-4: no events here but older ones elsewhere says there is more, not that there is nothing', async () => {
  const view = decisions()
  view.show({ items: withQuestion() })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer({ events: [], more: true })
  assert.match(pastOf(view.card()).visibleText(), /^이전 대화가 더 있습니다/)
  assert.doesNotMatch(pastOf(view.card()).visibleText(), /지난 대화가 없습니다/)
})

test('AC-4: an item with no question has its history too', async () => {
  const view = decisions()
  view.show({ items: [item('a', { number: 7 })] })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer({ events: [{ id: 'e1', at: AT, kind: 'made', actor: 'bot', text: 'made it' }] })
  assert.match(pastOf(view.card()).visibleText(), /^봇 만듦 지금 made it$/)
})

test('AC-5: the history completes a question cut to 400, and the mark goes away', async () => {
  const view = decisions()
  const items = withQuestion({ text: cutAt(400) })
  const truncated = { ...NOTHING_CUT, questions: true }
  view.show({ truncated, items })
  view.card().onlyButton('전문 보기').click()
  view.card().onlyButton(PAST).click()
  const complete = '가'.repeat(1000)
  await view.asked[0]!.answer({ questionEventId: 'ev-1', questionText: complete })
  assert.equal(view.card().byClass('question-text')[0]!.visibleText(), complete)
  assert.deepEqual(cutBadge(view.card()), [])
  assert.deepEqual(fullNote(view.card()), [])
  view.card().onlyButton(PAST).click()
  assert.equal(view.card().byClass('question-text')[0]!.visibleText(), complete, 'also with the history closed')

  view.show({ truncated, items: withQuestion({ eventId: 'ev-2', text: cutAt(400) }) })
  assert.equal(view.card().byClass('question-text')[0]!.visibleText(), cutAt(400), 'a new question is not completed with the old one')
  assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
})

test('AC-5: a question past 4000 stays marked after the history completed it', async () => {
  const view = decisions()
  view.show({ truncated: { ...NOTHING_CUT, questions: true }, items: withQuestion({ text: cutAt(400) }) })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer({ questionEventId: 'ev-1', questionText: cutAt(4000), questionTruncated: true })
  assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
  assert.deepEqual(fullNote(view.card()), ['4000자까지만 보여 줍니다. 나머지는 Orca의 항목 화면에서 볼 수 있습니다.'])
  assert.equal(view.card().byClass('question-text')[0]!.visibleText(), cutAt(4000))
})

test('AC-5: the history says when a question was past 4000, also where the Snapshot text does not show it', async () => {
  const view = decisions()
  view.show({ items: withQuestion({ text: 'shorter once its paths were hidden' }) })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer({ questionEventId: 'ev-1', questionText: 'shorter once its paths were hidden', questionTruncated: true })
  assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
})

for (const questionEventId of ['ev_b', undefined]) {
  const other = questionEventId ?? 'a question with no id'

  test(`AC-5: the text of ${other} does not show under the choices of the question shown`, async () => {
    const view = decisions()
    const asking = question({
      eventId: 'ev_a', text: cutAt(400), decisions: [{ question: 'A: publish the release?', replies: [reply('Publish')], multi: false }],
    })
    view.show({ truncated: { ...NOTHING_CUT, questions: true }, items: [item('a', { question: asking })] })
    view.card().onlyButton('전문 보기').click()
    view.card().onlyButton(PAST).click()
    await view.asked[0]!.answer({ ...historyOf('said before'), questionEventId, questionText: 'B: archive the release?' })
    assert.equal(view.card().byClass('question-text')[0]!.visibleText(), cutAt(400))
    assert.doesNotMatch(view.card().visibleText(), /archive/)
    assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
    assert.deepEqual(fullNote(view.card()), ['자료가 커서 400자로 줄였습니다. 지난 대화 보기를 누르면 전문을 읽습니다.'])
    assert.match(pastOf(view.card()).visibleText(), /said before/)
  })

  test(`AC-5: ${other} past 4000 does not mark the question shown`, async () => {
    const view = decisions()
    view.show({ items: withQuestion({ eventId: 'ev_a', text: 'A: publish the release?' }) })
    view.card().onlyButton(PAST).click()
    await view.asked[0]!.answer({ questionEventId, questionText: cutAt(4000), questionTruncated: true })
    assert.deepEqual(cutBadge(view.card()), [])
    assert.deepEqual(fullNote(view.card()), [])
  })
}

type Asked = { eventId: string; text: string }

/** One question of the CLI, as build() puts it in the Snapshot and as its history answers it. */
function readAsCli({ eventId, text }: Asked): { shown: Item; answer: ItemHistoryAnswer } {
  const { raw, baseTime } = loadRaw('hub')
  const rawItem = Object.values(raw.items!).flatMap((read) => read!.data!.items).find((i) => i.status === 'needs_you')!
  Object.assign(rawItem.question!, { eventId, text })
  const shown = build(raw, null, baseTime, null).items.find((i) => i.uid === rawItem.uid)!
  const data = { text: `said about ${text.slice(0, 1)}`, note: null, status: null, from: null, to: null, answers: null, ask: null }
  const show: RawBotItemShow = { item: rawItem, events: [{ id: 'e1', kind: 'comment', at: AT, actor: null, data }], nextCursor: null }
  return { shown, answer: itemHistoryOf(show, new Map()) }
}

const withAsked = (shown: Item, change: Partial<Question>): Item => ({ ...shown, question: { ...shown.question!, ...change } })
const shortened = (shown: Item): Item => withAsked(shown, { text: `${shown.question!.text.slice(0, 399)}…` })
const DRAFT_A: Asked = { eventId: '~/draft-a', text: 'A'.repeat(1000) }
const DRAFT_B: Asked = { eventId: '~/draft-b', text: 'B'.repeat(1000) }

test('AC-5: two questions whose ids became the same hidden path do not complete each other', async () => {
  const [a, b] = [readAsCli(DRAFT_A), readAsCli(DRAFT_B)]
  assert.deepEqual([a.shown.question!.eventId, b.shown.question!.eventId], ['~', '~'])
  for (const answer of [b.answer, { ...b.answer, questionEventId: '~' }]) {
    const view = decisions()
    view.show({ truncated: { ...NOTHING_CUT, questions: true }, items: [shortened(a.shown)] })
    view.card().onlyButton('전문 보기').click()
    view.card().onlyButton(PAST).click()
    await view.asked[0]!.answer(answer)
    assert.equal(view.card().byClass('question-text')[0]!.visibleText(), `${'A'.repeat(399)}…`)
    assert.deepEqual(cutBadge(view.card()), ['질문이 잘림'])
    assert.deepEqual(fullNote(view.card()), ['자료가 커서 400자로 줄였습니다. 지난 대화 보기를 누르면 전문을 읽습니다.'])
  }
})

test('AC-4: another question under the same hidden path drops what was read of the one before, and starts closed', async () => {
  const [a, b] = [readAsCli(DRAFT_A), readAsCli(DRAFT_B)]
  const nexts: Item[] = [
    b.shown, { ...a.shown, lastActivityAt: a.shown.lastActivityAt + 1 }, withAsked(a.shown, { gist: 'another gist' }), withAsked(a.shown, { decisions: [] }),
  ]
  for (const next of nexts) {
    const view = decisions()
    view.show({ items: [a.shown] })
    view.card().onlyButton(PAST).click()
    await view.asked[0]!.answer(a.answer)
    assert.match(pastOf(view.card()).visibleText(), /said about A/)
    view.show({ items: [next] })
    assert.equal(isOpen(view.card()), false)
    assert.doesNotMatch(view.card().visibleText(), /said about A/)
    assert.equal(view.asked.length, 1)
    view.show({ items: [a.shown] })
    assert.equal(isOpen(view.card()), false)
    view.card().onlyButton(PAST).click()
    assert.equal(view.asked.length, 2)
  }
})

test('AC-4: an answer about the question before that comes late does not show under the same hidden path', async () => {
  const [a, b] = [readAsCli(DRAFT_A), readAsCli(DRAFT_B)]
  const view = decisions()
  view.show({ items: [a.shown] })
  view.card().onlyButton(PAST).click()
  view.show({ items: [b.shown] })
  await view.asked[0]!.answer(a.answer)
  view.card().onlyButton(PAST).click()
  assert.doesNotMatch(view.card().visibleText(), /said about A/)
  assert.equal(view.asked.length, 2)
})

test('AC-4: a question under a hidden path is read once while nothing of it changes', async () => {
  const { shown, answer } = readAsCli(DRAFT_A)
  const view = decisions()
  view.show({ items: [shown] })
  const toggle = view.card().onlyButton(PAST)
  toggle.click()
  await view.asked[0]!.answer(answer)
  view.show({ items: [structuredClone(shown)] }, AT + MINUTE)
  assert.equal(isOpen(view.card()), true)
  toggle.click()
  toggle.click()
  assert.match(pastOf(view.card()).visibleText(), /said about A/)
  assert.equal(view.asked.length, 1)
})

test('AC-4: a question with an id of its own stays read and open when its item changes', async () => {
  const { shown, answer } = readAsCli({ ...DRAFT_A, eventId: 'ev_1' })
  const view = decisions()
  view.show({ items: [shown] })
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer(answer)
  view.show({ items: [{ ...shortened(shown), lastActivityAt: shown.lastActivityAt + 1 }] })
  assert.equal(isOpen(view.card()), true)
  assert.match(pastOf(view.card()).visibleText(), /said about A/)
  assert.equal(view.asked.length, 1)
})

const MOVE = '봇으로 이동'
const COPY = '항목 번호 복사'
const said = (card: FakeElement) => card.byRole('status').filter((s) => s.shown()).map((s) => s.visibleText()).join('')

test('AC-6: going to the bot asks for its home, and only a bot with a home can be gone to', async () => {
  const view = decisions()
  view.show({ items: [item('a', { botId: BOT_A.id })] })
  const move = view.card().onlyButton(MOVE)
  assert.equal(move.disabled, false)
  assert.equal(move.getAttribute('title'), null)
  move.click()
  await settle()
  assert.deepEqual(view.went, [{ kind: 'bot', botId: BOT_A.id }])
  assert.equal(said(view.card()), '')

  view.show({ items: [item('a', { botId: BOT_A.id })], bots: hub.bots.map((b) => ({ ...b, home: false })) })
  assert.equal(move.disabled, true)
  assert.equal(move.getAttribute('title'), '이 봇의 홈 작업공간을 찾지 못했습니다')
  view.show({ items: [item('a', { botId: BOT_A.id })], bots: [] })
  assert.equal(move.disabled, true, 'a bot nobody knows')
  move.click()
  assert.equal(view.went.length, 1)
  assert.match(view.card().visibleText(), /알 수 없는 봇/)
})

test('AC-6: going nowhere says so for a moment', async () => {
  for (const how of ['none', new Error('unavailable')] as const) {
    const view = decisions()
    view.env.how = how
    view.show({ items: [item('a')] })
    view.card().onlyButton(MOVE).click()
    await settle()
    assert.equal(said(view.card()), '이동할 곳을 찾지 못했습니다')
    view.draw(AT + 10 * 1000)
    assert.equal(said(view.card()), '')
  }
})

test('AC-6: copying puts the item number on the clipboard by execCommand, and says so for a moment', () => {
  const view = decisions()
  view.show({ items: [item('a', { number: 42 })] })
  const copy = view.card().onlyButton(COPY)
  copy.focus()
  const elements = view.document.body.all(() => true).length
  view.env.now = AT + 500
  copy.click()
  assert.deepEqual(view.document.copied, ['42'])
  assert.equal(said(view.card()), '복사됨')
  assert.equal(view.document.body.all(() => true).length, elements, 'the field it copied from is gone')
  assert.equal(view.document.activeElement, copy, 'the focus stays on the button')
  view.draw(AT + 2000)
  assert.equal(said(view.card()), '복사됨')
  view.draw(AT + 4000)
  assert.equal(said(view.card()), '')
})

test('AC-6: a frame that may not copy says it did not', () => {
  const view = decisions()
  view.document.copyWorks = false
  view.show({ items: [item('a')] })
  view.card().onlyButton(COPY).click()
  assert.deepEqual(view.document.copied, [])
  assert.equal(said(view.card()), '복사하지 못했습니다')

  const throwing = decisions()
  throwing.document.execCommand = () => {
    throw new Error('not allowed')
  }
  throwing.show({ items: [item('a')] })
  const elements = throwing.document.body.all(() => true).length
  throwing.card().onlyButton(COPY).click()
  assert.equal(said(throwing.card()), '복사하지 못했습니다')
  assert.equal(throwing.document.body.all(() => true).length, elements)
})

test('AC-6: the avatar is the picture once it is there and safe, and a text until then', () => {
  const picture = 'data:image/png;base64,AAAA'
  const view = decisions()
  const bots = hub.bots.map((b) => ({ ...b, avatarKey: b.id === HUB.id ? 'mascot:A1' : null, fallback: '🦊' }))
  view.show({ items: [item('a')], bots })
  const avatar = () => view.card().byClass('avatar')[0]!
  assert.equal(avatar().visibleText(), '🦊')
  view.pictures.set('mascot:A1', picture)
  view.draw()
  const [img] = avatar().all((el) => el.tagName === 'IMG')
  assert.equal(img!.src, picture)
  assert.equal(img!.alt, '')
  view.draw(AT + MINUTE)
  assert.equal(avatar().all((el) => el.tagName === 'IMG')[0], img, 'not drawn again')
  for (const unsafe of ['https://example.com/a.png', 'data:text/html;base64,AAAA', null]) {
    view.pictures.set('mascot:A1', unsafe)
    view.draw()
    assert.equal(avatar().all((el) => el.tagName === 'IMG').length, 0)
    assert.equal(avatar().visibleText(), '🦊')
  }
})

test('AC-6: an item with no question can be gone to, copied and read back too', () => {
  const view = decisions()
  view.show({ items: [item('a')] })
  assert.deepEqual([PAST, MOVE, COPY].map((name) => view.card().buttons(name).length), [1, 1, 1])
})

test('every text of an opened card follows the language', async () => {
  const view = decisions()
  const bots = hub.bots.map((b) => ({ ...b, home: false }))
  view.show({ bots, signals: [], truncated: { ...NOTHING_CUT, questions: true }, items: [item('a', { question: { ...THREE, text: `${'x'.repeat(399)}…` } })] })
  view.card().onlyButton('전문 보기').click()
  view.card().onlyButton(PAST).click()
  await view.asked[0]!.answer({ more: true, events: [{ id: 'e1', at: AT, kind: 'made', actor: 'user', text: 'x', truncated: true }] })
  view.card().onlyButton(COPY).click()
  const korean = view.el.visibleText()
  setLanguage('en')
  view.draw()
  assert.notEqual(view.el.visibleText(), korean)
  assert.doesNotMatch(view.el.visibleText(), /[가-힣]/)
  const attributes = view.el.all(() => true).flatMap((el) => ['aria-label', 'title'].map((name) => el.getAttribute(name) ?? ''))
  assert.doesNotMatch(attributes.join(' '), /[가-힣]/)
})

const css = cssRules(readRepoFile('src/panel/panel.css'))
const declared = (selector: string, property: string): string[] =>
  css
    .filter((rule) => rule.selector.split(',').some((one) => one.trim() === selector))
    .flatMap((rule) => rule.declarations.split(';'))
    .map((declaration) => declaration.split(/:(.*)/s).map((half) => half.trim()))
    .flatMap(([name, value]) => (name === property && value !== undefined ? [value] : []))

test('AC-1: each zone has a colour of its own, from a variable of Orca', () => {
  const colours = ['needs', 'waiting', 'signals'].map((zone) => {
    const [border] = declared(`.zone-${zone}`, 'border-inline-start-color')
    const [title] = declared(`.zone-${zone} .zone-title`, 'color')
    assert.match(border ?? '', /^var\(--orca-[a-z-]+\)$/)
    assert.match(title ?? '', /^var\(--orca-[a-z-]+\)$/)
    return `${border} ${title}`
  })
  assert.equal(new Set(colours).size, 3, colours.join(' | '))
})

test('AC-3: a choice looks like text, not like a button', () => {
  assert.deepEqual(declared('.decision-choice', 'cursor'), ['default'])
  assert.deepEqual(declared('.decision-choice', 'user-select'), ['text'])
  for (const property of ['border', 'background', 'background-color', 'box-shadow', 'border-radius', 'transition']) {
    assert.deepEqual(declared('.decision-choice', property), [], property)
  }
  assert.deepEqual(css.filter((rule) => /decision-choice[^s]*:(hover|active|focus)/.test(rule.selector)), [])
})

const staleSignal = (uid: string, thresholdMinutes = 30): Signal => ({ kind: 'stale-needs-you', botId: HUB.id, itemUid: uid, since: AT - HOUR, thresholdMinutes })
const longWaiting = (uid: string): Signal => ({ kind: 'long-waiting', botId: HUB.id, itemUid: uid, since: AT - 25 * HOUR })

const STALE_RULE_30 = '추정 기준: 답이 필요한 항목의 마지막 활동이 30분보다 오래됨'
const LONG_RULE = '추정 기준: 기다린 지 24시간이 넘음'

test('#17 AC-3: a stale decision has ⚠ and says it is a guess, with its rule; another has neither', () => {
  const view = decisions()
  view.show({ items: [item('old', { lastActivityAt: AT - HOUR }), item('new')], signals: [staleSignal('old')] })
  const [old, fresh] = view.cards() as [FakeElement, FakeElement]
  const badge = (card: FakeElement) => card.byClass('decision-stale').filter((b) => b.shown())
  assert.deepEqual(badge(old).map((b) => [b.visibleText(), b.getAttribute('title')]), [['⚠ 오래됨 (추정)', STALE_RULE_30]])
  assert.equal(old.getAttribute('data-stale'), '')
  assert.deepEqual([badge(fresh), fresh.getAttribute('data-stale')], [[], null])

  view.show({ items: [item('old', { lastActivityAt: AT - HOUR }), item('new')], signals: [staleSignal('old', 15)] })
  assert.match(badge(old)[0]!.getAttribute('title')!, /15분보다/)
  view.show({ items: [item('old'), item('new')], signals: [] })
  assert.deepEqual([badge(old), old.getAttribute('data-stale')], [[], null])
})

test('#17 AC-3: stale decisions go first, then the longest waiting, then by uid', () => {
  const view = decisions()
  view.show({
    items: [
      item('c', { lastActivityAt: AT - 3 * HOUR }), item('b', { lastActivityAt: AT - HOUR }), item('a', { lastActivityAt: AT - HOUR }),
      item('d', { lastActivityAt: AT - 2 * HOUR }), item('e', { lastActivityAt: AT - 2 * HOUR }),
    ],
    signals: [staleSignal('b'), staleSignal('e'), staleSignal('a')],
  })
  assert.deepEqual(questionsShown(view.el), ['title of e', 'title of a', 'title of b', 'title of c', 'title of d'])
})

test('#17 AC-3: an item waiting long is marked weakly as a guess, with its rule; another is not', () => {
  const view = decisions()
  view.show({
    items: [waiting('long', { number: 7, lastActivityAt: AT - 25 * HOUR }), waiting('short', { number: 8 })],
    signals: [longWaiting('long')],
  })
  view.el.onlyButton('기다리는 중 2건').click()
  const [long, short] = view.zone('waiting').byClass('row') as [FakeElement, FakeElement]
  assert.equal(long.visibleText(), 'hub #7 title of long 오래 기다림 (추정) 1일째 기다림 기다리는 이유가 적혀 있지 않습니다')
  assert.deepEqual([long.getAttribute('title'), long.getAttribute('data-long-waiting'), long.className], [LONG_RULE, '', 'row row-long-waiting'])
  assert.doesNotMatch(short.visibleText(), /추정|오래/)
  assert.deepEqual([short.getAttribute('title'), short.getAttribute('data-long-waiting'), short.className], [null, null, 'row'])
})

const ONE_OF_EACH: Signal[] = [
  staleSignal('s', 45),
  { kind: 'orphan-in-progress', botId: HUB.id, itemUid: 'o', since: AT - 2 * HOUR },
  { kind: 'failed-automation', botId: HUB.id, automationId: 'auto', since: AT - HOUR },
  { kind: 'failed-worker', botId: HUB.id, agentKey: 'wk', since: AT - HOUR },
  { kind: 'blocked-agent', botId: HUB.id, agentKey: 'ag', since: AT - HOUR },
  longWaiting('l'),
]

test('#17 AC-3: each kind of signal has its own rule in the signals zone, under a note that all are guesses', () => {
  const view = decisions()
  view.show({ items: [], signals: ONE_OF_EACH })
  assert.equal(view.zone('signals').byClass('note')[0]!.visibleText(), '읽은 값으로 미룬 추정입니다')
  assert.deepEqual(view.zone('signals').byClass('row').map((row) => [row.byClass('signal-kind')[0]!.visibleText(), row.getAttribute('title')]), [
    ['오래된 결정 대기', '추정 기준: 답이 필요한 항목의 마지막 활동이 45분보다 오래됨'],
    ['작업자 없는 진행 중', '추정 기준: 진행 중인 항목에 일하는 작업자 연결이 없고, 그 봇에 일하는 에이전트도 없고, 마지막 활동이 60분보다 오래됨'],
    ['실패한 자동화', '추정 기준: 마지막 실행 결과가 실패로 분류됨(이름에 fail·error·timeout)'],
    ['실패한 작업자', '추정 기준: 감독 작업자의 상태가 실패이거나 주의 표시에 실패·중단이 있음(최근 24시간, 시각을 모르면 포함)'],
    ['막힌 에이전트', '추정 기준: 에이전트의 상태가 막힘(권한 확인 등)'],
    ['오래 기다림', LONG_RULE],
  ])
})

test('#17 AC-3: in English each rule says it is estimated', () => {
  const view = decisions()
  setLanguage('en')
  view.show({ items: [item('s'), waiting('l')], signals: ONE_OF_EACH })
  view.el.onlyButton('Waiting 1').click()
  const titles = [...view.zone('signals').byClass('row'), ...view.zone('waiting').byClass('row'), ...view.el.byClass('decision-stale')].map((el) => el.getAttribute('title')!)
  assert.equal(titles.length, 8)
  for (const title of titles) assert.match(title, /^Estimated when: \S/)
  assert.match(view.cards()[0]!.visibleText(), /⚠ old \(estimated\)/)
  assert.match(view.zone('waiting').visibleText(), /\(estimated\)/)
  assert.match(view.zone('signals').byClass('note')[0]!.visibleText(), /Estimated/)
})

const BOT_B = hub.bots[2]!
const chipsIn = (el: FakeElement) => el.byClass('related-chip').filter((c) => c.shown()).map((c) => [c.getAttribute('data-confidence'), c.visibleText()])

const linkedItems = () => [
  item('asks', {
    number: 5, related: ['same', 'far', 'near'], relatedConfidence: { same: 'high', far: 'medium', near: 'low' },
  }),
  item('same', { number: 7, botId: HUB.id, status: 'in_progress' }),
  item('far', { number: 42, botId: BOT_B.id, status: 'planned' }),
  item('near', { number: 9, botId: BOT_A.id, status: 'waiting' }),
]

for (const [language, label, chips] of [
  ['ko', '연결 항목 (확실한 정도)', ['#7 · 높음', `#42 ${BOT_B.name} · 중간`, `#9 ${BOT_A.name} · 낮음`]],
  ['en', 'Linked items (confidence)', ['#7 · High', `#42 ${BOT_B.name} · Medium`, `#9 ${BOT_A.name} · Low`]],
] as const) {
  test(`#19 AC-3: ${language}: a decision has a chip for each linked item, surest first; how sure is in the words and in data-confidence`, () => {
    setLanguage(language)
    const view = decisions()
    view.show({ items: linkedItems() })
    const [group] = view.card().byClass('related-chips')
    assert.ok(group!.shown())
    assert.deepEqual(group!.byClass('related-label').map((l) => l.visibleText()), [label])
    assert.deepEqual(chipsIn(group!), [['high', chips[0]], ['medium', chips[1]], ['low', chips[2]]])
    assert.ok(group!.byClass('related-chip').every((c) => c.tagName === 'SPAN'))
  })
}

test('#19 AC-3: a decision linked to nothing shows no chips, and shows them when links come, till they go', () => {
  const view = decisions()
  const group = () => view.card().byClass('related-chips')[0]!
  view.show({ items: [item('asks')] })
  assert.deepEqual([group().shown(), group().visibleText()], [false, ''])
  view.show({ items: linkedItems() })
  assert.equal(chipsIn(view.card()).length, 3)
  view.show({ items: linkedItems().map((i) => ({ ...i, related: [], relatedConfidence: undefined })) })
  assert.equal(group().shown(), false)
})

test('#19 AC-3: a link to an item that is not in the snapshot has no chip; one whose bot is not known says so', () => {
  const view = decisions()
  const items = linkedItems()
  view.show({ items: items.slice(0, 3), bots: [HUB] })
  assert.deepEqual(chipsIn(view.card()).map(([, text]) => text), ['#7 · 높음', '#42 알 수 없는 봇 · 중간'])
  view.show({ items: items.slice(0, 1) })
  assert.equal(view.card().byClass('related-chips')[0]!.shown(), false)
})

test('#19 AC-3: the same chips stay the same elements as time goes by, and follow the language', () => {
  const view = decisions()
  view.show({ items: linkedItems() })
  const before = view.card().byClass('related-chip')
  view.draw(AT + MINUTE)
  assert.deepEqual(view.card().byClass('related-chip').map((c, i) => c === before[i]), [true, true, true])
  setLanguage('en')
  view.draw(AT + 2 * MINUTE)
  assert.deepEqual(chipsIn(view.card())[0], ['high', '#7 · High'])
  assert.equal(view.card().byClass('related-label')[0]!.visibleText(), 'Linked items (confidence)')
})

test('#19 AC-3: names in chips are text only: no attribute and no element comes of them', () => {
  const hostile = `<img src=x onerror=alert(1)> "' {name}`
  const view = decisions()
  view.show({ items: linkedItems(), bots: hub.bots.map((b) => (b.id === HUB.id ? b : { ...b, name: hostile })) })
  const group = view.card().byClass('related-chips')[0]!
  assert.equal(chipsIn(group)[1]![1], `#42 ${hostile} · 중간`)
  assert.deepEqual(group.all((el) => el.tagName === 'IMG'), [])
  for (const el of group.all(() => true)) assert.ok(el.attributeValues().every((v) => !v.includes('onerror')))
})

test('#19 AC-2: links change no number on the decisions screen', () => {
  const texts = (items: Item[]) => {
    const view = decisions()
    view.show({ items })
    return [view.cards().length, view.el.byClass('summary')[0]!.visibleText(), view.zone('waiting').all((el) => el.tagName === 'H2')[0]!.accessibleName()]
  }
  assert.deepEqual(texts(linkedItems()), texts(linkedItems().map(({ relatedConfidence: _, ...i }) => ({ ...i, related: [] }))))
})

test('#19 AC-3: how sure a link is has its own line around the chip: solid, dashed, dotted', () => {
  const styles = new Map(css.flatMap(({ selector, declarations }) => {
    const confidence = selector.match(/\.related-chip\[data-confidence="(\w+)"\]/)?.[1]
    const style = declarations.match(/border-style:\s*(\w+)/)?.[1]
    return confidence === undefined || style === undefined ? [] : [[confidence, style] as const]
  }))
  assert.deepEqual(Object.fromEntries(styles), { high: 'solid', medium: 'dashed', low: 'dotted' })
})
