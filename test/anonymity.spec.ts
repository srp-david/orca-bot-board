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

test('docs, README, CHANGELOG and demo data have nothing that identifies a person', () => {
  const files = anonymityTargets()
  assert.ok(files.includes('docs/design.md'), 'scans docs/design.md')
  assert.ok(files.includes('README.md'), 'scans README.md')
  assert.deepEqual(files.flatMap((f) => checkAnonymity(f, readRepoFile(f))), [])
})
