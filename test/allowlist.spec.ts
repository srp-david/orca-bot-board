import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commandArgs, type Query } from '../src/reader/allowlist.ts'

const BOT = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const KEY = 'local.bot-board'

/** The arguments a query becomes, or a failed assertion when it is rejected. */
function argsOf(query: Query): readonly string[] {
  const result = commandArgs(query)
  assert.ok(result.ok, `rejected: ${JSON.stringify(query)}`)
  return result.args
}

/** Untyped on purpose: these come from outside the type system (panel messages, CLI output). */
function isRejected(query: unknown): boolean {
  return commandArgs(query as Query).ok === false
}

test('each of the 11 query kinds becomes the argument array in docs/design.md 12.1', () => {
  const cases: [Query, string[]][] = [
    [{ kind: 'bot.list' }, ['bot', 'list', '--json']],
    [{ kind: 'bot.item.list', bot: BOT }, ['bot', 'item', 'list', '--bot', BOT, '--json']],
    [
      { kind: 'bot.item.list', bot: BOT, status: 'needs-you', limit: 100, cursor: 'n:42_ab-C' },
      [
        'bot', 'item', 'list', '--bot', BOT, '--status', 'needs-you', '--limit', '100',
        '--cursor', 'n:42_ab-C', '--json',
      ],
    ],
    [{ kind: 'bot.item.show', item: '123456789' }, ['bot', 'item', 'show', '123456789', '--json']],
    [{ kind: 'bot.work.list', bot: BOT }, ['bot', 'work', 'list', '--bot', BOT, '--json']],
    [{ kind: 'bot.chats', bot: BOT }, ['bot', 'chats', '--bot', BOT, '--json']],
    [{ kind: 'worktree.ps', limit: 500 }, ['worktree', 'ps', '--limit', '500', '--json']],
    [{ kind: 'automations.list' }, ['automations', 'list', '--json']],
    [
      { kind: 'orchestration.inbox', limit: 1 },
      ['orchestration', 'inbox', '--limit', '1', '--full', '--json'],
    ],
    [{ kind: 'orchestration.workerList' }, ['orchestration', 'worker-list', '--json']],
    [
      { kind: 'orchestration.workerList', limit: 25 },
      ['orchestration', 'worker-list', '--limit', '25', '--json'],
    ],
    [{ kind: 'plugin.list' }, ['plugin', 'list', '--json']],
    [{ kind: 'plugin.open', key: KEY }, ['plugin', 'open', KEY, '--panel', 'board', '--json']],
  ]
  for (const [query, expected] of cases) assert.deepEqual(argsOf(query), expected, query.kind)
  const kinds = new Set(cases.map(([query]) => query.kind))
  assert.equal(kinds.size, 11)
})

test('bot item list takes one --status word from the CLI and keeps the optional flags in order', () => {
  for (const status of ['planned', 'in-progress', 'waiting', 'needs-you', 'done', 'canceled'] as const) {
    assert.deepEqual(argsOf({ kind: 'bot.item.list', bot: BOT, status }), [
      'bot', 'item', 'list', '--bot', BOT, '--status', status, '--json',
    ])
  }
  assert.deepEqual(argsOf({ kind: 'bot.item.list', bot: BOT, cursor: 'c1', limit: 5 }), [
    'bot', 'item', 'list', '--bot', BOT, '--limit', '5', '--cursor', 'c1', '--json',
  ])
  // An optional field set to undefined is the same as leaving it out.
  assert.deepEqual(argsOf({ kind: 'bot.item.list', bot: BOT, status: undefined }), [
    'bot', 'item', 'list', '--bot', BOT, '--json',
  ])
})

test('accepts values at the edges of each check', () => {
  assert.ok(argsOf({ kind: 'bot.chats', bot: BOT.toUpperCase() }))
  assert.ok(argsOf({ kind: 'bot.item.show', item: '0' }))
  assert.ok(argsOf({ kind: 'bot.item.list', bot: BOT, cursor: 'x'.repeat(400) }))
  assert.ok(argsOf({ kind: 'plugin.open', key: 'a'.repeat(81) + '.bot-board' }))
  assert.ok(argsOf({ kind: 'plugin.open', key: '0.x_y-z.bot-board' }))
})

test('rejects commands that are not on the list, including every write command', () => {
  for (const kind of [
    'orchestration.check', 'orchestration.send', 'orchestration.reply', 'bot.item.set',
    'bot.item.add', 'bot.item.done', 'automations.create', 'terminal.send', 'worktree.create',
    'bot list', 'BOT.LIST', '', 'toString', '__proto__', 'constructor', 'hasOwnProperty',
  ]) {
    assert.ok(isRejected({ kind }), kind)
  }
  assert.ok(isRejected({ kind: 'bot.item.set', item: '1', status: 'done' }))
  assert.ok(isRejected({ kind: 'orchestration.check', limit: 10 }))
})

test('rejects anything that is not a plain query object', () => {
  for (const query of [null, undefined, 42, 'bot list --json', ['bot', 'list', '--json'], {}]) {
    assert.ok(isRejected(query), JSON.stringify(query))
  }
})

test('rejects fields a kind does not have and missing required fields', () => {
  assert.ok(isRejected({ kind: 'bot.list', extra: '--all' }))
  assert.ok(isRejected({ kind: 'bot.list', json: false }))
  assert.ok(isRejected({ kind: 'orchestration.inbox', limit: 10, full: false }))
  assert.ok(isRejected({ kind: 'bot.item.list' }))
  assert.ok(isRejected({ kind: 'bot.item.show' }))
  assert.ok(isRejected({ kind: 'worktree.ps' }))
  assert.ok(isRejected({ kind: 'orchestration.inbox' }))
  assert.ok(isRejected({ kind: 'plugin.open' }))
})

test('rejects bot ids that are not UUIDs', () => {
  for (const bot of [
    'my-bot', `${BOT} --json`, ` ${BOT}`, `"${BOT}"`, `'${BOT}'`, '--all', `--${BOT}`,
    BOT.replaceAll('-', ''), `${BOT}0`, BOT.replace('0a', 'zz'), '', 42, null,
  ]) {
    assert.ok(isRejected({ kind: 'bot.item.list', bot }), String(bot))
    assert.ok(isRejected({ kind: 'bot.work.list', bot }), String(bot))
    assert.ok(isRejected({ kind: 'bot.chats', bot }), String(bot))
  }
})

test('rejects item numbers that are not 1 to 9 digits', () => {
  for (const item of ['1234567890', '', '-1', '1 2', '12--', '--1', '"7"', '1.5', '１', 7, null]) {
    assert.ok(isRejected({ kind: 'bot.item.show', item }), String(item))
  }
})

test('rejects cursors outside the cursor pattern and any value with -- in it', () => {
  for (const cursor of [
    '', 'a b', "a'b", 'a"b', 'a`b', 'a--b', '--all', '--', 'a/b', 'a\nb', 'a=b',
    'x'.repeat(401), 12,
  ]) {
    assert.ok(isRejected({ kind: 'bot.item.list', bot: BOT, cursor }), JSON.stringify(cursor))
  }
})

test('rejects limits that are not whole numbers in range', () => {
  for (const limit of [0, 101, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '10', null]) {
    assert.ok(isRejected({ kind: 'bot.item.list', bot: BOT, limit }), String(limit))
    assert.ok(isRejected({ kind: 'orchestration.inbox', limit }), String(limit))
    assert.ok(isRejected({ kind: 'orchestration.workerList', limit }), String(limit))
  }
  for (const limit of [0, 501, 2.5, '500']) {
    assert.ok(isRejected({ kind: 'worktree.ps', limit }), String(limit))
  }
})

test('rejects statuses that are not one fixed word', () => {
  for (const status of [
    'needs_you', 'Needs you', 'NEEDS-YOU', 'needs-you,done', 'all', '--all', ' done', '', 3,
  ]) {
    assert.ok(isRejected({ kind: 'bot.item.list', bot: BOT, status }), String(status))
  }
})

test('rejects plugin keys outside the key pattern and any key with -- in it', () => {
  for (const key of [
    'other-plugin', 'bot-board', '.bot-board', 'Local.bot-board', '-x.bot-board',
    'a b.bot-board', 'x.bot-board --json', 'x.bot-board.y', 'a--b.bot-board',
    'a'.repeat(82) + '.bot-board', '', 1,
  ]) {
    assert.ok(isRejected({ kind: 'plugin.open', key }), String(key))
  }
})

test('a rejection names the problem without echoing the value', () => {
  const secret = 'secret value with spaces'
  const result = commandArgs({ kind: 'bot.item.list', bot: secret } as unknown as Query)
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.ok(result.reason.length > 0)
  assert.ok(!result.reason.includes(secret))
})
