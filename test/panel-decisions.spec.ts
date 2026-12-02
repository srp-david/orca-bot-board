// The decisions screen as drawn (docs/design.md 3.2, 8.4, 10; ADR 0001 F14).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import { initialState, reduce } from '../src/panel/store.ts'
import { createDecisions } from '../src/panel/views/decisions.ts'
import type { Bot, Item, ItemHistoryAnswer, NavigateTarget, Snapshot } from '../src/protocol.ts'
import { setLanguage } from '../src/shared/i18n/index.ts'
import { FakeDocument, asDocument, asFake, type FakeElement } from './panel-fakes.ts'
import { HOUR, MINUTE } from './schedule-fakes.ts'
import { expectedPath } from './snapshot-fixtures.ts'

afterEach(() => setLanguage('ko'))

const hub = JSON.parse(readFileSync(expectedPath('hub'), 'utf8')) as Snapshot
const AT = hub.builtAt
const [HUB, BOT_A] = hub.bots as [Bot, Bot]

const NOTHING_CUT: Snapshot['truncated'] = { items: false, flows: false, agents: false, automations: false, questions: false }

const item = (uid: string, change: Partial<Item> = {}): Item => ({
  uid, number: 1, botId: HUB.id, title: `title of ${uid}`, status: 'needs_you', chat: { id: '', kind: 'chat', title: '' }, madeByBotId: null,
  question: null, wait: null, links: [], lastActivityAt: AT - MINUTE, createdAt: AT - HOUR, related: [], ...change,
})

/** Lets what was promised so far come back. */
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
