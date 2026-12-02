import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rawInputFromFixture } from '../src/model/demo-input.ts'
import { build } from '../src/model/snapshot.ts'
import type { Bot, Flow, Snapshot } from '../src/protocol.ts'
import { createRawCollector, createRelationMail, planInputOf, URGENT_MAIL_MS } from '../src/raw-input.ts'
import type { Query } from '../src/reader/allowlist.ts'
import type { Result } from '../src/reader/orca-reader.ts'
import { loadFixture } from './snapshot-fixtures.ts'

function queryOf(command: string): Query | null {
  let m: RegExpMatchArray | null
  if (command === 'bot list --json') return { kind: 'bot.list' }
  if ((m = command.match(/^bot item list --bot (\S+) --json$/))) return { kind: 'bot.item.list', bot: m[1]! }
  if ((m = command.match(/^bot item show (\d+) --json$/))) return { kind: 'bot.item.show', item: m[1]! }
  if ((m = command.match(/^bot work list --bot (\S+) --json$/))) return { kind: 'bot.work.list', bot: m[1]! }
  if ((m = command.match(/^bot chats --bot (\S+) --json$/))) return { kind: 'bot.chats', bot: m[1]! }
  if ((m = command.match(/^worktree ps --limit (\d+) --json$/))) return { kind: 'worktree.ps', limit: Number(m[1]) }
  if (command === 'automations list --json') return { kind: 'automations.list' }
  if ((m = command.match(/^orchestration inbox --limit (\d+) --full --json$/))) return { kind: 'orchestration.inbox', limit: Number(m[1]) }
  if (command.startsWith('orchestration worker-list')) return { kind: 'orchestration.workerList' }
  return null
}

function hubReads() {
  const fixture = loadFixture('hub')
  const reads = Object.entries(fixture.responses).map(([command, data]) => {
    const query = queryOf(command)
    assert.ok(query, command)
    return { query, result: { ok: true, data } as Result, at: fixture.baseTime }
  })
  return { fixture, reads }
}

const BOT_A = '00000000-0000-4000-8000-000000030d46'
const BOT_B = '00000000-0000-4000-8000-000000030d48'
const failed = (): Result => ({ ok: false, error: { code: 'cli_error', message: 'cli_error happened' } })

test('every read of the hub demo, collected, builds the same Snapshot as the demo itself', () => {
  const { fixture, reads } = hubReads()
  const collector = createRawCollector()
  for (const read of reads) assert.equal(collector.add(read), true)
  assert.deepEqual(
    build(collector.raw(), null, fixture.baseTime, null),
    build(rawInputFromFixture(fixture), null, fixture.baseTime, null),
  )
})

test('a failing read keeps the last good value, when it was read, and the error', () => {
  const { fixture, reads } = hubReads()
  const collector = createRawCollector()
  for (const read of reads) collector.add(read)
  const later = fixture.baseTime + 60_000
  collector.add({ query: { kind: 'bot.list' }, result: failed(), at: later })
  collector.add({ query: { kind: 'bot.item.list', bot: BOT_A }, result: failed(), at: later })

  const snap = build(collector.raw(), null, later, null)
  const bots = snap.sources.find((s) => s.source === 'bots')!
  assert.equal(bots.ok, false)
  assert.equal(bots.lastOkAt, fixture.baseTime)
  assert.equal(bots.error?.code, 'cli_error')
  assert.equal(snap.bots.length, 6, 'the last good bot list is still shown')
  assert.equal(snap.items.filter((i) => i.botId === BOT_A).length > 0, true, "bot-a's last items are still shown")
  assert.equal(snap.sources.find((s) => s.source === 'items')!.error?.code, 'cli_error')

  const good = reads.find((r) => r.query.kind === 'bot.list')!
  collector.add({ ...good, at: later + 1 })
  const again = build(collector.raw(), null, later + 1, null).sources.find((s) => s.source === 'bots')!
  assert.deepEqual([again.ok, again.lastOkAt, again.error], [true, later + 1, null])
})

test('a first read that fails has no data; output that does not parse counts as a failure', () => {
  const collector = createRawCollector()
  collector.add({ query: { kind: 'orchestration.inbox', limit: 50 }, result: failed(), at: 5 })
  assert.deepEqual(collector.raw().inbox, { data: null, lastOkAt: null, error: { code: 'cli_error', message: 'cli_error happened' } })

  const { reads } = hubReads()
  collector.add(reads.find((r) => r.query.kind === 'orchestration.inbox')!)
  collector.add({ query: { kind: 'orchestration.inbox', limit: 50 }, result: { ok: true, data: { ok: true, result: {} } }, at: 9 })
  const inbox = collector.raw().inbox!
  assert.notEqual(inbox.data, null)
  assert.equal(inbox.error?.code, 'invalid_output')
})

test('per-bot reads of a bot that left the bot list are dropped', () => {
  const { reads } = hubReads()
  const collector = createRawCollector()
  for (const read of reads) collector.add(read)
  assert.ok(collector.raw().items?.[BOT_A])
  const list = reads.find((r) => r.query.kind === 'bot.list')!
  const data = structuredClone(list.result) as { ok: true; data: { result: { bots: { id: string }[] } } }
  data.data.result.bots = data.data.result.bots.filter((b) => b.id !== BOT_A)
  collector.add({ ...list, result: data })
  const raw = collector.raw()
  assert.equal(raw.items?.[BOT_A], undefined)
  assert.equal(raw.work?.[BOT_A], undefined)
  assert.equal(raw.chats?.[BOT_A], undefined)
  assert.ok(raw.items?.[BOT_B])
})

test('opening the panel is not data: plugin reads are not collected', () => {
  const collector = createRawCollector()
  assert.equal(collector.add({ query: { kind: 'plugin.list' }, result: { ok: true, data: {} }, at: 1 }), false)
  assert.equal(collector.add({ query: { kind: 'plugin.open', key: 'local.bot-board' }, result: { ok: true, data: {} }, at: 1 }), false)
  assert.deepEqual(collector.raw(), {})
})

const botList = (counts: Record<string, number>): Result => ({
  ok: true,
  data: {
    ok: true,
    result: {
      bots: Object.entries(counts).map(([id, count]) => ({
        id, name: 'bot-a', agent: 'codex', paused: false, specialty: '', chats: { count, home: true },
      })),
    },
  },
})
const chatsRead = (): Result => ({ ok: true, data: { ok: true, result: { bot: 'bot-a', chats: [] } } })

test('chatCountChanged: bots whose chat count moved since their chats were last read', () => {
  const collector = createRawCollector()
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 1, [BOT_B]: 2 }), at: 1 })
  assert.deepEqual(collector.chatCountChanged(), [], 'a bot seen for the first time has not changed')
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 2, [BOT_B]: 2 }), at: 2 })
  assert.deepEqual(collector.chatCountChanged(), [BOT_A])
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 2, [BOT_B]: 2 }), at: 3 })
  assert.deepEqual(collector.chatCountChanged(), [BOT_A], 'still changed until its chats are read')
  collector.add({ query: { kind: 'bot.chats', bot: BOT_A }, result: failed(), at: 4 })
  assert.deepEqual(collector.chatCountChanged(), [BOT_A], 'a failed chats read does not count')
  collector.add({ query: { kind: 'bot.chats', bot: BOT_A }, result: chatsRead(), at: 5 })
  assert.deepEqual(collector.chatCountChanged(), [])
})

test('chatCountChanged: a count that went back (1 to 2 to 1) stays changed until a chats read works', () => {
  const collector = createRawCollector()
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 1 }), at: 1 })
  collector.add({ query: { kind: 'bot.chats', bot: BOT_A }, result: chatsRead(), at: 2 })
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 2 }), at: 3 })
  collector.add({ query: { kind: 'bot.chats', bot: BOT_A }, result: failed(), at: 4 })
  collector.add({ query: { kind: 'bot.list' }, result: failed(), at: 5 })
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 1 }), at: 6 })
  assert.deepEqual(collector.chatCountChanged(), [BOT_A])
  collector.add({ query: { kind: 'bot.chats', bot: BOT_A }, result: chatsRead(), at: 7 })
  assert.deepEqual(collector.chatCountChanged(), [])
})

test('a read of a bot that has left the list, arriving late, brings nothing back; it starts over when it returns', () => {
  const { reads } = hubReads()
  const late = reads.filter((r) => 'bot' in r.query && r.query.bot === BOT_A)
  assert.deepEqual(late.map((r) => r.query.kind).sort(), ['bot.chats', 'bot.item.list', 'bot.work.list'])
  const collector = createRawCollector()
  for (const read of late) collector.add(read)
  assert.ok(collector.raw().chats?.[BOT_A], 'kept while there is no bot list yet')
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 1, [BOT_B]: 1 }), at: 1 })
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 2, [BOT_B]: 1 }), at: 2 })
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_B]: 1 }), at: 3 })
  for (const read of late) collector.add(read)
  collector.add({ query: { kind: 'bot.chats', bot: BOT_A }, result: failed(), at: 4 })
  for (const field of ['items', 'work', 'chats'] as const) {
    assert.deepEqual(Object.keys(collector.raw()[field] ?? {}), [], field)
  }
  collector.add({ query: { kind: 'bot.list' }, result: botList({ [BOT_A]: 5, [BOT_B]: 1 }), at: 5 })
  assert.equal(collector.raw().chats?.[BOT_A], undefined, 'its chats are not read yet')
  assert.deepEqual(collector.chatCountChanged(), [], 'seen for the first time again')
})

function relationMail() {
  const collector = createRawCollector()
  const mail = createRelationMail(collector)
  const read = (query: Query, result: Result) => {
    if (collector.add({ query, result, at: 1 })) mail.add({ query, result, at: 1 })
  }
  const strangers = (from: number, to: number): Result => ({
    ok: true,
    data: {
      ok: true,
      result: {
        messages: Array.from({ length: to - from + 1 }, (_, i) => ({
          id: `m${from + i}`, sequence: from + i, type: 'handoff', from_handle: 'term-x', to_handle: 'term-y', created_at: '2026-10-01T08:20:00.000Z',
        })),
      },
    },
  })
  return {
    list: (counts: Record<string, number> = { [BOT_A]: 1 }) => read({ kind: 'bot.list' }, botList(counts)),
    listFails: () => read({ kind: 'bot.list' }, failed()),
    chats: (bot = BOT_A) => read({ kind: 'bot.chats', bot }, chatsRead()),
    inbox: (from: number, to: number) => read({ kind: 'orchestration.inbox', limit: 50 }, strangers(from, to)),
    sequences: () => mail.input()?.inbox?.data?.messages.map((m) => m.sequence) ?? null,
  }
}

test('mail that waits is kept up to 500, the highest sequences', () => {
  const m = relationMail()
  m.list()
  m.chats()
  m.inbox(1, 499)
  m.inbox(500, 502)
  assert.equal(m.sequences(), null, 'a round first')
  m.list()
  const sequences = m.sequences()!
  assert.deepEqual([sequences.length, sequences[0], sequences.at(-1)], [500, 3, 502])
})

test('mail that came after the bot list waits for the next one, though the mail before it goes', () => {
  const m = relationMail()
  m.list()
  m.chats()
  m.inbox(1, 1)
  m.list()
  m.inbox(1, 2)
  assert.deepEqual(m.sequences(), [1])
  m.list()
  assert.deepEqual(m.sequences(), [1, 2])
})

test('mail waits for the chats its own list changed, not for those a later list changes', () => {
  const m = relationMail()
  m.list({ [BOT_A]: 1, [BOT_B]: 1 })
  m.chats(BOT_A)
  m.chats(BOT_B)
  m.inbox(1, 1)
  m.listFails()
  assert.equal(m.sequences(), null, 'a list that fails is not the one after it')
  m.list({ [BOT_A]: 2, [BOT_B]: 1 })
  assert.equal(m.sequences(), null)
  m.list({ [BOT_A]: 2, [BOT_B]: 2 })
  m.chats(BOT_A)
  assert.deepEqual(m.sequences(), [1])
})

test('mail does not wait for the chats of a bot that leaves the list meanwhile', () => {
  const m = relationMail()
  m.list({ [BOT_A]: 1, [BOT_B]: 1 })
  m.chats(BOT_A)
  m.chats(BOT_B)
  m.inbox(1, 1)
  m.list({ [BOT_A]: 2, [BOT_B]: 2 })
  m.chats(BOT_A)
  assert.equal(m.sequences(), null)
  m.list({ [BOT_A]: 2 })
  assert.deepEqual(m.sequences(), [1])
})

const NOW = 1_790_000_000_000
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function bot(n: number, over: Partial<Pick<Bot, 'working'>> & Partial<Bot['counts']> = {}): Bot {
  return {
    id: id(n), name: `bot-${n}`, provider: 'codex', paused: false, specialty: '', avatarKey: null, fallback: 'b', home: false,
    counts: { needsYou: over.needsYou ?? 0, inProgress: over.inProgress ?? 0, waiting: over.waiting ?? 0, planned: over.planned ?? 0 },
    working: over.working ?? 0, lastActivityAt: null, lastSaid: null,
  }
}

function mail(at: number, from: Flow['from'], to: Flow['to']): Flow {
  return { id: `m${at}`, at, kind: 'status', from, to, subject: '', firstLine: '', itemNumbers: [] }
}

function snapshotWith(bots: Bot[], flows: Flow[] = []): Snapshot {
  return {
    rev: 1, builtAt: NOW, sources: [], bots, items: [], agents: [], automations: [], flows, graph: { edges: [], structure: 'flat' }, signals: [],
    score: { working: 0, byProvider: {}, needsYou: 0, blocked: 0, failed: 0 },
    truncated: { items: false, flows: false, agents: false, automations: false, questions: false },
  }
}

test('urgent bots: a decision waiting, an item in progress, mail in the last 10 minutes, or an agent working', () => {
  const snap = snapshotWith(
    [
      bot(1),
      bot(2, { needsYou: 1 }),
      bot(3, { inProgress: 2 }),
      bot(4, { working: 1 }),
      bot(5, { waiting: 3, planned: 1 }),
      bot(6),
      bot(7),
      bot(8),
    ],
    [
      mail(NOW - URGENT_MAIL_MS, { kind: 'bot', botId: id(6) }, { kind: 'worker' }),
      mail(NOW - 60_000, { kind: 'run' }, { kind: 'bot', botId: id(7) }),
      mail(NOW - URGENT_MAIL_MS - 1, { kind: 'bot', botId: id(8) }, { kind: 'bot', botId: id(1) }),
    ],
  )
  assert.equal(URGENT_MAIL_MS, 10 * 60_000)
  assert.deepEqual(planInputOf(snap, NOW, [id(5)]), {
    botIds: [1, 2, 3, 4, 5, 6, 7, 8].map(id),
    urgentBotIds: [2, 3, 4, 6, 7].map(id),
    chatCountChanged: [id(5)],
  })
})

test('a mail to or from a bot that is not on the list makes no bot urgent', () => {
  const snap = snapshotWith([bot(1)], [mail(NOW, { kind: 'bot', botId: id(9) }, { kind: 'bot', botId: id(9) })])
  assert.deepEqual(planInputOf(snap, NOW, [id(9)]), { botIds: [id(1)], urgentBotIds: [], chatCountChanged: [] })
})
