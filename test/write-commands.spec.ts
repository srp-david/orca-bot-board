import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkWriteCommands, listFiles, readRepoFile } from './guards.ts'

const rulesOf = (file: string, content: string) =>
  checkWriteCommands(file, content).map((v) => v.rule)

test('catches write commands spelled with spaces', () => {
  for (const command of [
    'item add', 'item set', 'item comment', 'item done', 'item cancel',
    'orchestration send', 'orchestration reply', 'orchestration check', 'orchestration dispatch',
    'automations create', 'automations edit', 'automations remove', 'terminal send',
  ]) {
    assert.deepEqual(rulesOf('src/x.ts', `run('orca bot ${command} 42')`), [command], command)
  }
})

test('catches write commands spelled as argument arrays, with any quote', () => {
  assert.deepEqual(rulesOf('src/x.ts', `run(exe, ['bot', 'item', 'add', '--json'])`), ['item add'])
  assert.deepEqual(rulesOf('src/x.ts', `["orchestration" ,  "reply"]`), ['orchestration reply'])
  assert.deepEqual(rulesOf('src/x.ts', 'const args = [`automations`,\n  `remove`]'), ['automations remove'])
  assert.deepEqual(rulesOf('src/x.ts', `['terminal', "send"]`), ['terminal send'])
  assert.deepEqual(rulesOf('src/x.ts', `['orchestration', 'check']`), ['orchestration check'])
})

test('catches worker-start, worker-stop, task-create and gate- wherever they appear', () => {
  assert.deepEqual(rulesOf('src/x.ts', `const verb = 'worker-start'`), ['worker-start'])
  assert.deepEqual(rulesOf('src/x.ts', `// worker-stop later`), ['worker-stop'])
  assert.deepEqual(rulesOf('src/x.ts', `"task-create"`), ['task-create'])
  assert.deepEqual(rulesOf('src/x.ts', `const sub = 'gate-resolve'`), ['gate-'])
  // In array form these are both an orchestration sub-command and a unique word.
  assert.deepEqual(rulesOf('src/x.ts', `['orchestration', 'worker-start']`).sort(), [
    'orchestration worker-start', 'worker-start',
  ])
})

test('catches worker-start, worker-stop, task-create and gate- inside longer words', () => {
  assert.deepEqual(rulesOf('src/x.ts', `const label = 'prefix_worker-stop'`), ['worker-stop'])
  assert.deepEqual(rulesOf('src/x.ts', `run2worker-start`), ['worker-start'])
  assert.deepEqual(rulesOf('src/x.ts', `subtask-create`), ['task-create'])
  assert.deepEqual(rulesOf('src/x.ts', `navigate-to`), ['gate-'])
})

test('does not flag short words on their own', () => {
  const ok = [
    `reply(); check(); dispatch(); send(); add(); set(); done()`,
    `const item = { done: true }; items.add(x); settings.set('a', 1)`,
    `'item', 'list'`, `'orchestration', 'inbox'`, `bot item list --json`,
    `orchestration worker-list`, `const shellPath = 1`, `const forked = spawned`,
  ]
  for (const content of ok) assert.deepEqual(rulesOf('src/x.ts', content), [], content)
})

test('catches every other way to start a process, outside src/reader/orca-reader.ts', () => {
  const code = [
    `import { execFile } from 'node:child_process'`,
    `execFileSync(exe, args)`,
    `execSync('orca')`,
    `spawnSync(exe, args)`,
    `fork ('./child.js')`,
    `const cp = require("child_process")`,
  ].join('\n')
  assert.deepEqual(checkWriteCommands('src/worker.ts', code), [
    { file: 'src/worker.ts', line: 1, rule: 'execFile' },
    { file: 'src/worker.ts', line: 1, rule: 'child_process' },
    { file: 'src/worker.ts', line: 2, rule: 'execFileSync' },
    { file: 'src/worker.ts', line: 3, rule: 'execSync' },
    { file: 'src/worker.ts', line: 4, rule: 'spawnSync' },
    { file: 'src/worker.ts', line: 5, rule: 'fork(' },
    { file: 'src/worker.ts', line: 6, rule: 'child_process' },
  ])
  assert.deepEqual(checkWriteCommands('src/reader/orca-reader.ts', code), [])
  assert.deepEqual(checkWriteCommands('src/reader/allowlist.ts', 'execFile(exe, args)'), [
    { file: 'src/reader/allowlist.ts', line: 1, rule: 'execFile' },
  ])
})

test('process rules match whole words: a longer name that only contains one passes', () => {
  // Each unrelated name is paired with the real use it resembles, which is still caught.
  const pairs: [string, string, string][] = [
    ['const child_process_count = 0', `import { execFile as run } from 'node:child_process'`, 'child_process'],
    ['let my_child_process = null', `const cp = require('node:child_process')`, 'child_process'],
    ['respawn(worker)', 'spawn(exe)', 'spawn('],
    ['codec.reexec(task)', 'cp.exec(command)', 'exec('],
    ['const o = { subshell: true }', 'const o = { shell: true }', 'shell:'],
    ['const execFiles = []', 'execFile(exe, args)', 'execFile'],
  ]
  for (const [unrelated, real, rule] of pairs) {
    assert.deepEqual(rulesOf('src/worker.ts', unrelated), [], unrelated)
    assert.ok(rulesOf('src/worker.ts', real).includes(rule), real)
  }
})

test('process rules end a word where a TypeScript name ends: $ and any Unicode letter are part of it', () => {
  const pairs: [string, string, string][] = [
    ['const $child_process = 0', `import { execFile as run } from 'node:child_process'`, 'child_process'],
    ['let child_process수 = 1', `const cp = require("child_process")`, 'child_process'],
    ['const 모형execFile = () => 0', 'execFile(exe, args)', 'execFile'],
    ['const execSync$ = 0', 'execSync(command)', 'execSync'],
    ['모형spawn(exe)', 'spawn(exe)', 'spawn('],
    ['$exec(command)', 'cp.exec(command)', 'exec('],
    ['const o = { 모형shell: true }', 'const o = { shell: true }', 'shell:'],
    ['fork$(path)', 'fork(path)', 'fork('],
  ]
  for (const [unrelated, real, rule] of pairs) {
    assert.deepEqual(rulesOf('src/worker.ts', unrelated), [], unrelated)
    assert.ok(rulesOf('src/worker.ts', real).includes(rule), real)
  }
})

test('allows exec( spawn( shell: only in src/reader/orca-reader.ts', () => {
  const code = `exec(a)\nspawn(b)\nconst o = { shell: false }`
  assert.deepEqual(checkWriteCommands('src/worker.ts', code), [
    { file: 'src/worker.ts', line: 1, rule: 'exec(' },
    { file: 'src/worker.ts', line: 2, rule: 'spawn(' },
    { file: 'src/worker.ts', line: 3, rule: 'shell:' },
  ])
  assert.deepEqual(checkWriteCommands('src/reader/orca-reader.ts', code), [])
  assert.deepEqual(rulesOf('src/reader/orca-reader.ts', `['item', 'done']`), ['item done'])
})

test('catches exec( spawn( shell: with whitespace before the bracket or colon', () => {
  const code = `spawn (noop)\nexec\t(cmd)\nconst o = { shell : true }\nconst p = { shell\n: true }`
  assert.deepEqual(checkWriteCommands('src/worker.ts', code), [
    { file: 'src/worker.ts', line: 1, rule: 'spawn(' },
    { file: 'src/worker.ts', line: 2, rule: 'exec(' },
    { file: 'src/worker.ts', line: 3, rule: 'shell:' },
    { file: 'src/worker.ts', line: 4, rule: 'shell:' },
  ])
  assert.deepEqual(checkWriteCommands('src/reader/orca-reader.ts', code), [])
})

test('no file under src/ has a write command', () => {
  const files = listFiles('src')
  assert.ok(files.includes('src/worker.ts'), 'scans src/')
  assert.deepEqual(files.flatMap((f) => checkWriteCommands(f, readRepoFile(f))), [])
})
