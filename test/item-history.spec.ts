// The history of one item as the panel gets it, from `bot item show` (docs/design.md 8.4, 9, 12.4).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawBotItemShow, RawItemEvent, RawItemEventData } from '../src/model/guards.ts'
import { parseBotItemShow } from '../src/model/guards.ts'
import { itemHistoryOf } from '../src/model/history.ts'
import { build } from '../src/model/snapshot.ts'
import { loadFixture, loadRaw } from './snapshot-fixtures.ts'

const BOT = '00000000-0000-4000-8000-000000000001'
const OTHER_BOT = '00000000-0000-4000-8000-000000000002'
const NAMES = new Map([[BOT, 'hub']])

const NO_DATA: RawItemEventData = { text: null, note: null, status: null, from: null, to: null, answers: null, ask: null }

const event = (at: number, data: Partial<RawItemEventData> = {}, more: Partial<RawItemEvent> = {}): RawItemEvent => ({
  id: `ev-${at}`, kind: 'status', at, actor: { kind: 'bot', botId: BOT, chatId: null }, data: { ...NO_DATA, ...data }, ...more,
})

const show = (events: RawItemEvent[], more: { question?: string; eventId?: string; nextCursor?: string } = {}): RawBotItemShow => ({
  item: {
    uid: 'item-1', number: 1, status: 'needs_you', title: 'demo title', owner: { botId: BOT, name: 'hub' }, chat: null, madeBy: null,
    question: more.question === undefined ? null : { eventId: more.eventId ?? 'ev-q', text: more.question, gist: '', decisions: [] },
    wait: null, links: [], createdAt: 0, lastActivityAt: 0, updatedAt: 0,
  },
  events,
  nextCursor: more.nextCursor ?? null,
})

const textOf = (data: Partial<RawItemEventData>, more: Partial<RawItemEvent> = {}) =>
  itemHistoryOf(show([event(1, data, more)]), NAMES).events[0]!.text

test('the demo item answers its events oldest first, with who did what and the whole question', () => {
  const parsed = parseBotItemShow(loadFixture('hub').responses['bot item show 1 --json'])
  assert.ok(parsed.ok)
  const hubId = '00000000-0000-4000-8000-000000030d43'
  assert.deepEqual(itemHistoryOf(parsed.value, new Map([[hubId, 'hub']])), {
    events: [
      { id: 'ev_1_1', at: 1790841300000, kind: 'made', actor: 'hub', text: '배포 창 일정 확정' },
      { id: 'ev_1_2', at: 1790842500000, kind: 'status', actor: 'hub', text: '모든 사전 점검이 끝났습니다. 배포 시간대를 결정해 주세요.\n배포 창을 언제로 잡을까요?' },
    ],
    more: false,
    questionEventId: 'ev_1_2',
    questionText: '모든 사전 점검이 끝났습니다. 배포 시간대를 결정해 주세요.\n배포 창을 언제로 잡을까요?',
  })
})

test('the text of an event is its text, then its note, then what it asks, then its answers, then its move', () => {
  const ask = { context: 'ctx', questions: [{ prompt: 'one?', options: [], recommended: null, multi: false }, { prompt: 'two?', options: [], recommended: null, multi: false }] }
  const all = { text: 'text', note: 'note', ask, answers: 'answers', from: 'planned', to: 'in_progress' }
  assert.equal(textOf(all), 'text')
  assert.equal(textOf({ ...all, text: '' }), 'note')
  assert.equal(textOf({ ...all, text: '  ', note: '' }), 'ctx\none?\ntwo?')
  assert.equal(textOf({ ...all, text: null, note: null, ask: { context: '', questions: [] } }), 'answers')
  assert.equal(textOf({ from: 'planned', to: 'in_progress' }), 'planned → in_progress')
  assert.equal(textOf({ to: 'waiting' }), 'waiting')
  assert.equal(textOf({}, { kind: 'made' }), 'demo title')
  assert.equal(textOf({}), '')
  assert.equal(textOf({}, { data: null }), '')
})

test('the actor is a known name of the bot, or only the kind of actor', () => {
  const actorOf = (actor: RawItemEvent['actor']) => itemHistoryOf(show([event(1, {}, { actor })]), NAMES).events[0]!.actor
  assert.equal(actorOf(null), 'unknown')
  assert.equal(actorOf({ kind: 'bot', botId: BOT, chatId: null }), 'hub')
  assert.equal(actorOf({ kind: 'bot', botId: OTHER_BOT, chatId: null }), 'bot')
  assert.equal(actorOf({ kind: 'bot', botId: null, chatId: null }), 'bot')
  assert.equal(actorOf({ kind: 'user', botId: null, chatId: null }), 'user')
})

test('a text of 4000 code points is whole; one of 4001 is cut to 4000 and marked', () => {
  const texts = ['🦊'.repeat(4000), '🦊'.repeat(4001)]
  const [whole, cut] = itemHistoryOf(show(texts.map((text, i) => event(i, { text }))), NAMES).events
  assert.equal(whole!.text, texts[0])
  assert.ok(!('truncated' in whole!))
  assert.equal(cut!.text, `${'🦊'.repeat(3999)}…`)
  assert.equal(cut!.truncated, true)

  const question = (text: string) => itemHistoryOf(show([], { question: text }), NAMES)
  assert.deepEqual(question('가'.repeat(4000)), { events: [], more: false, questionEventId: 'ev-q', questionText: '가'.repeat(4000) })
  assert.deepEqual(question('가'.repeat(4001)), {
    events: [], more: false, questionEventId: 'ev-q', questionText: `${'가'.repeat(3999)}…`, questionTruncated: true,
  })
  assert.deepEqual(itemHistoryOf(show([]), NAMES), { events: [], more: false })
})

test('the question is named by its event, also when it has no text, and an item with no question names none', () => {
  assert.deepEqual(itemHistoryOf(show([], { question: '', eventId: 'ev-2' }), NAMES), { events: [], more: false, questionEventId: 'ev-2' })
  assert.ok(!('questionEventId' in itemHistoryOf(show([]), NAMES)))
})

test('a question whose id a path may stand for, or that is past 256 bytes, is not named: another one could have the same name', () => {
  const named = (eventId: string) => itemHistoryOf(show([], { question: 'q', eventId }), NAMES)
  const path = 'C:\\demo-drive\\draft'
  for (const eventId of ['~/draft-a', '~/draft-b', '/home/example/a', path, `ev ${path}`, '~', 'ev~1', 'x'.repeat(257), '가'.repeat(86)]) {
    assert.deepEqual(named(eventId), { events: [], more: false, questionText: 'q' }, eventId)
  }
  for (const eventId of ['ev_1_2', 'x'.repeat(256), `${'가'.repeat(85)}x`]) assert.equal(named(eventId).questionEventId, eventId)
})

test('the latest 50 events are answered, oldest first whatever the order they came in', () => {
  const events = Array.from({ length: 51 }, (_, i) => event(i)).reverse()
  const all = itemHistoryOf(show(events.slice(0, 50)), NAMES)
  assert.deepEqual([all.events.length, all.events[0]!.at, all.events.at(-1)!.at, all.more], [50, 1, 50, false])
  const cut = itemHistoryOf(show(events), NAMES)
  assert.deepEqual([cut.events.length, cut.events[0]!.at, cut.events.at(-1)!.at, cut.more], [50, 1, 50, true])
})

test('a next page says there is more', () => {
  assert.equal(itemHistoryOf(show([event(1)], { nextCursor: 'c-1' }), NAMES).more, true)
  assert.equal(itemHistoryOf(show([event(1)]), NAMES).more, false)
})

test('no local path is in any text of the answer', () => {
  const path = 'C:\\demo-drive\\secret\\x.ts'
  const answer = itemHistoryOf(
    show(
      [
        event(1, { text: `see ${path}` }),
        event(2, { note: `"${path}"` }),
        event(3, { answers: 'file:///home/example/secret/x' }),
        event(4, { from: path, to: '/home/example/secret' }),
        event(5, { ask: { context: '~/secret/a', questions: [{ prompt: path, options: [], recommended: null, multi: false }] } }),
        event(6, {}, { id: path, kind: path, actor: { kind: path, botId: null, chatId: null } }),
      ],
      { question: `open ${path} or https://example.com/a` },
    ),
    NAMES,
  )
  assert.doesNotMatch(JSON.stringify(answer), /secret|demo-drive|example\//)
  assert.equal(answer.events[0]!.text, 'see ~')
  assert.equal(answer.questionText, 'open ~ or https://example.com/a')
})

function asBuildShows(text: string, eventId = 'ev-q') {
  const { raw, baseTime } = loadRaw('hub')
  const item = Object.values(raw.items!).flatMap((read) => read!.data!.items).find((i) => i.status === 'needs_you')!
  Object.assign(item.question!, { text, eventId })
  return build(raw, null, baseTime, null).items.find((i) => i.uid === item.uid)!.question!
}

test('paths are hidden and texts cut exactly as build() does for the Snapshot', () => {
  const paths = [
    'C:\\demo-drive\\a b\\x.ts', 'd:/data/x', '\\\\fileserver\\share\\x', '//fileserver/share/x', '/home/example/x', '/Users/example/x y',
    '/root/x', '~/x', 'file:///home/example/x', 'file://server/x', 'file:', 'https://example.com/~/x', 'http://example.com/a(b)c', 'ssh://host/home/example/x', '/demo/x', 'a/b',
  ]
  const around = [
    ['', ''], ['see ', ', done'], ['"', '" end'], ["'", "'"], ['`', '`'], ['(', ')'], ['[link](', ')'], ['<', '>'], ['-I', '.'], ['x=', ']'],
    ['https://example.com/a', ''], ['https://example.com/a)', ''], ['end.', '!?'], ['', '(1)[id]'], ['한글', '에서'], ['a\n', '\r\nb'], ['🦊', '…'],
  ]
  for (const path of paths) {
    for (const [before, after] of around) {
      const text = `${before}${path}${after}`
      const answer = itemHistoryOf(show([], { question: text, eventId: text }), NAMES)
      const built = asBuildShows(text, text)
      assert.equal(answer.questionText, built.text, JSON.stringify(text))
      assert.equal(answer.questionEventId, built.eventId === text && !text.includes('~') ? text : undefined, JSON.stringify(text))
    }
  }
  for (const text of ['/home/example/x '.repeat(900), `${'가'.repeat(3990)} C:\\demo-drive\\long\\path`, `${'x'.repeat(3998)}"C:\\a b" tail`]) {
    assert.equal(itemHistoryOf(show([], { question: text }), NAMES).questionText, asBuildShows(text).text)
  }
})
