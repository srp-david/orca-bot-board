import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anonymityTargets, checkAnonymity, readRepoFile } from './guards.ts'

// Violation examples are glued from pieces so no committed file holds a whole one.
const rulesOf = (content: string) => checkAnonymity('docs/x.md', content).map((v) => v.rule)

test('catches e-mail addresses', () => {
  assert.deepEqual(rulesOf('mail ' + 'alice' + '@' + 'example.com' + ' now'), ['email'])
  assert.deepEqual(rulesOf('<' + 'first.last+tag' + '@' + 'mail.example.org' + '>'), ['email'])
})

test('catches paths under a home folder on Windows, macOS and Linux', () => {
  assert.deepEqual(rulesOf('see ' + 'C:' + '\\Users\\' + 'someone\\repo'), ['home-path', 'drive-path'])
  assert.deepEqual(rulesOf('see ' + 'd:' + '/users/' + 'someone/repo'), ['home-path', 'drive-path'])
  assert.deepEqual(rulesOf('open ' + '/' + 'Users/' + 'someone/repo'), ['home-path'])
  assert.deepEqual(rulesOf('`' + '/' + 'home/' + 'someone/.config`'), ['home-path'])
})

test('catches paths that start with a drive letter', () => {
  assert.deepEqual(rulesOf('in ' + 'D:' + '\\work\\repo'), ['drive-path'])
  assert.deepEqual(rulesOf('in ' + 'e:' + '/tmp'), ['drive-path'])
})

test('catches UUIDs that do not have the demo shape', () => {
  const real = ['1b4e28ba', '2fa1', '11d2', '883f', '0016d3cca427'].join('-')
  assert.deepEqual(rulesOf(`bot ${real}`), ['uuid'])
  assert.deepEqual(rulesOf(`bot ${real.toUpperCase()}`), ['uuid'])
  assert.deepEqual(rulesOf('bot 00000000-0000-4000-8000-000000000001'), [])
})

test('catches non-demo UUIDs inside identifiers and file names', () => {
  const real = ['aaaaaaaa', 'bbbb', '4ccc', '8ddd', 'eeeeeeeeeeee'].join('-')
  assert.deepEqual(rulesOf('see bot_' + real + '.json'), ['uuid'])
  assert.deepEqual(rulesOf('id=' + real.toUpperCase() + '_x'), ['uuid'])
  assert.deepEqual(rulesOf('see bot_00000000-0000-4000-8000-000000000001.json'), [])
  // Not UUID-shaped: one hex digit too many in the first or last group.
  assert.deepEqual(rulesOf('x_a' + real), [])
  assert.deepEqual(rulesOf(real + 'e_x'), [])
})

test('reports file and line but not the matched text', () => {
  const email = 'alice' + '@' + 'example.com'
  const found = checkAnonymity('docs/x.md', `line one\nwrite to ${email}`)
  assert.deepEqual(found, [{ file: 'docs/x.md', line: 2, rule: 'email' }])
  assert.ok(!JSON.stringify(found).includes(email))
})

test('leaves ordinary text alone', () => {
  const ok = [
    'https://example.com/docs and http://localhost:8080/',
    '`@media (prefers-reduced-motion)` and `@import`, version react@18.3.1',
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '%LOCALAPPDATA%\\Programs\\orca\\resources\\bin\\orca.exe',
    'dirname(process.execPath)/resources/bin/orca[.exe]',
    'bot item list --bot <UUID>, time 12:30, ratio 3:2',
  ]
  for (const content of ok) assert.deepEqual(rulesOf(content), [], content)
})

test('catches non-allowlisted bot names, entity names and paths in demo fixture JSON', () => {
  const uuid = '00000000-0000-4000-8000-000000000001'
  const badBot = 'ali' + 'ce'
  const badRepo = 'my-' + 'corp'
  const badPath = '/opt/' + 'secret/repo'
  const badFixture = JSON.stringify({
    baseTime: 1790845200000,
    responses: {
      'bot list --json': {
        ok: true,
        result: {
          bots: [{ id: uuid, name: badBot, agent: 'claude', paused: false, specialty: 'demo' }],
        },
      },
      [`bot chats --bot ${uuid} --json`]: {
        ok: true,
        result: {
          bot: 'hub',
          chats: [{ id: uuid, home: true, closed: false, self: true, title: 'Private' + 'Chat', lastActivityAt: 1 }],
        },
      },
      'worktree ps --limit 500 --json': {
        ok: true,
        result: {
          worktrees: [{
            worktreeId: 'ws-1',
            displayName: 'ws-1',
            branch: 'feat/' + 'real-branch',
            repo: badRepo,
            path: badPath,
            bot: 'bot-a',
            agents: [],
          }],
        },
      },
      'automations list --json': {
        ok: true,
        result: {
          automations: [{ id: uuid, name: 'Nightly' + 'Deploy', enabled: true }],
          items: [],
        },
      },
      'orchestration worker-list --limit 100 --json': {
        ok: true,
        result: {
          workers: [{ dispatchId: 'ctx_1', state: 'ready', workspace: 'client-' + 'app', host: 'host-1' }],
        },
      },
    },
  }, null, 2)

  const violations = checkAnonymity('demo/fixtures/bad.json', badFixture)
  const rules = violations.map((v) => v.rule)
  assert.ok(rules.includes('demo-bot-name'), 'flags non-allowlisted bot name')
  assert.ok(rules.includes('demo-name'), 'flags non-allowlisted entity names')
  assert.ok(rules.includes('demo-path'), 'flags non-/demo/ path')
  assert.equal(rules.filter((r) => r === 'demo-name').length, 5)
  const serialized = JSON.stringify(violations)
  for (const leaked of [badBot, badRepo, badPath, 'Private', 'Nightly', 'client-']) {
    assert.ok(!serialized.includes(leaked), `must not leak matched text: ${leaked}`)
  }
})

test('allows valid fake names and /demo/ paths in demo fixture JSON', () => {
  const uuid = '00000000-0000-4000-8000-000000000001'
  const okFixture = JSON.stringify({
    baseTime: 1790845200000,
    responses: {
      'bot list --json': {
        ok: true,
        result: {
          bots: [
            { id: uuid, name: 'hub', agent: 'claude', paused: false, specialty: 'Coordinates tasks' },
            { id: uuid, name: 'bot-aa', agent: 'codex', paused: false, specialty: 'Handles checks' },
            { id: uuid, name: 'lead-1', agent: 'claude', paused: false, specialty: 'Leads a group' },
            { id: uuid, name: 'worker-12', agent: 'antigravity', paused: false, specialty: 'Runs tasks' },
          ],
        },
      },
      [`bot chats --bot ${uuid} --json`]: {
        ok: true,
        result: {
          bot: 'hub',
          chats: [{ id: uuid, home: true, closed: false, self: true, title: 'hub-1', lastActivityAt: 1 }],
        },
      },
      'worktree ps --limit 500 --json': {
        ok: true,
        result: {
          worktrees: [{
            worktreeId: 'ws-1',
            displayName: 'bot-a-1',
            branch: 'branch-1',
            repo: 'repo-1',
            path: '/demo/bot-a/ws-1',
            bot: 'bot-a',
            hostId: 'host-1',
            environment: { id: 'env-1', name: 'env-1' },
            address: { environment: 'env-1', line: 'line-1', worktree: 'ws-1' },
            agents: [{ paneKey: 'agent-1', displayName: 'agent-1', conversationName: 'conv-1', state: 'working' }],
          }],
        },
      },
      'automations list --json': {
        ok: true,
        result: {
          automations: [{ id: uuid, name: 'auto-1', enabled: true, workspaceId: 'ws-1', executionTargetId: 'ws-1' }],
          items: [],
        },
      },
      'orchestration worker-list --limit 100 --json': {
        ok: true,
        result: {
          workers: [{ dispatchId: 'ctx_1', state: 'ready', workspace: 'ws-1', host: 'host-1', terminal: 'structworker:worker-1' }],
        },
      },
    },
  }, null, 2)

  assert.deepEqual(checkAnonymity('demo/fixtures/ok.json', okFixture), [])
})

test('docs, README, CHANGELOG and demo data have nothing that identifies a person', () => {
  const files = anonymityTargets()
  assert.ok(files.includes('docs/design.md'), 'scans docs/design.md')
  assert.ok(files.includes('README.md'), 'scans README.md')
  assert.deepEqual(files.flatMap((f) => checkAnonymity(f, readRepoFile(f))), [])
})
