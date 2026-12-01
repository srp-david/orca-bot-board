import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Query } from '../src/reader/allowlist.ts'
import {
  createOrcaReader,
  execOrca,
  type Exec,
  type ExecOptions,
  type ExecOutcome,
  type ReaderDeps,
  type Result,
} from '../src/reader/orca-reader.ts'
import { isRegularFile } from '../src/reader/orca-exe.ts'

// A made-up Windows computer: home folder with a Korean user name, Orca installed per user.
const HOME = 'C:' + '\\Users\\' + '사용자'
const APP = HOME + '\\AppData\\Local\\Programs\\orca\\Orca.exe'
const EXE = HOME + '\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
const BOT = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

type Call = { file: string; args: readonly string[]; options: ExecOptions }

const exited = (stdout: string, code = 0, stderr = ''): ExecOutcome => ({
  error: code === 0 ? null : { code, message: `Command failed: orca\n${stderr}` },
  stdout,
  stderr,
})

/** A fake executor that records each call and answers with `answer`. */
function fakeExec(answer: (call: Call) => ExecOutcome | Promise<ExecOutcome> = () => exited('{}')) {
  const calls: Call[] = []
  const exec: Exec = async (file, args, options) => {
    const call = { file, args, options }
    calls.push(call)
    return answer(call)
  }
  return { calls, exec }
}

function reader(exec: Exec, extra: Partial<ReaderDeps> = {}) {
  return createOrcaReader({
    exec,
    isFile: (path) => path === EXE,
    platform: 'win32',
    env: { Path: 'C:\\Windows' },
    home: HOME,
    execPath: APP,
    settings: () => ({}),
    ...extra,
  })
}

/** The error a failed result carries, or a failed assertion when the read succeeded. */
function errorOf(result: Result) {
  assert.equal(result.ok, false, JSON.stringify(result))
  if (result.ok) throw new Error('unreachable')
  return result.error
}

const ALLOWED: [Query, string[]][] = [
  [{ kind: 'bot.list' }, ['bot', 'list', '--json']],
  [
    { kind: 'bot.item.list', bot: BOT, status: 'waiting', limit: 50, cursor: 'c:1' },
    ['bot', 'item', 'list', '--bot', BOT, '--status', 'waiting', '--limit', '50', '--cursor', 'c:1', '--json'],
  ],
  [{ kind: 'bot.item.show', item: '42' }, ['bot', 'item', 'show', '42', '--json']],
  [{ kind: 'bot.work.list', bot: BOT }, ['bot', 'work', 'list', '--bot', BOT, '--json']],
  [{ kind: 'bot.chats', bot: BOT }, ['bot', 'chats', '--bot', BOT, '--json']],
  [{ kind: 'worktree.ps', limit: 200 }, ['worktree', 'ps', '--limit', '200', '--json']],
  [{ kind: 'automations.list' }, ['automations', 'list', '--json']],
  [{ kind: 'orchestration.inbox', limit: 20 }, ['orchestration', 'inbox', '--limit', '20', '--full', '--json']],
  [{ kind: 'orchestration.workerList', limit: 100 }, ['orchestration', 'worker-list', '--limit', '100', '--json']],
  [{ kind: 'plugin.list' }, ['plugin', 'list', '--json']],
  [{ kind: 'plugin.open', key: 'local.bot-board' }, ['plugin', 'open', 'local.bot-board', '--panel', 'board', '--json']],
]

test('a query not on the allowlist is rejected and the executor is never called', async () => {
  const { calls, exec } = fakeExec()
  const read = reader(exec).read
  const bad: unknown[] = [
    { kind: 'orchestration.check' },
    { kind: 'bot.item.set', item: '1', status: 'done' },
    { kind: 'bot.item.add', title: 'x' },
    { kind: 'orchestration.send', to: 'x' },
    { kind: 'automations.create' },
    { kind: 'bot.item.list', bot: `${BOT} --all` },
    { kind: 'bot.item.list', bot: `"${BOT}"` },
    { kind: 'bot.item.list', bot: BOT, cursor: 'a--b' },
    { kind: 'bot.item.list', bot: BOT, cursor: "it's" },
    { kind: 'bot.item.list', bot: 'not-a-uuid' },
    { kind: 'bot.item.show', item: '1234567890' },
    { kind: 'worktree.ps', limit: 501 },
    { kind: 'orchestration.inbox', limit: 2.5 },
    { kind: 'plugin.open', key: 'other.plugin' },
    { kind: 'bot.list', extra: '--x' },
    'bot list --json',
    null,
  ]
  for (const query of bad) {
    const error = errorOf(await read(query as Query))
    assert.equal(error.code, 'rejected', JSON.stringify(query))
  }
  assert.deepEqual(calls, [])
})

test('a query with getters or inherited fields is rejected before the executor; a plain one is not', async () => {
  const { calls, exec } = fakeExec()
  const read = reader(exec).read
  let reads = 0
  const bad: unknown[] = [
    { kind: 'bot.chats', get bot() { return reads++ === 0 ? BOT : '--all' } },
    Object.create({ kind: 'bot.list' }),
    Object.assign(Object.create({ bot: BOT }), { kind: 'bot.work.list' }),
    Object.assign(Object.create({ kind: 'bot.item.list', bot: BOT }), { cursor: 'c1' }),
  ]
  for (const query of bad) assert.equal(errorOf(await read(query as Query)).code, 'rejected')
  assert.deepEqual(calls, [])

  assert.equal((await read({ kind: 'bot.chats', bot: BOT })).ok, true)
  assert.deepEqual(calls.map((call) => call.args), [['bot', 'chats', '--bot', BOT, '--json']])
})

test('read answers rejected, never throws, for an object that throws when its fields are looked at', async () => {
  const { calls, exec } = fakeExec()
  const read = reader(exec).read
  const revocable = Proxy.revocable({ kind: 'bot.list' }, {})
  revocable.revoke()
  const boom = () => {
    throw new Error('trap')
  }
  const queries: unknown[] = [
    revocable.proxy,
    new Proxy({ kind: 'bot.list' }, { ownKeys: boom }),
    new Proxy({ kind: 'bot.list' }, { getPrototypeOf: boom }),
    new Proxy({ kind: 'bot.list' }, { getOwnPropertyDescriptor: boom }),
  ]
  for (const query of queries) {
    let pending: Promise<Result> | undefined
    assert.doesNotThrow(() => {
      pending = read(query as Query)
    })
    assert.ok(pending instanceof Promise)
    assert.equal(errorOf(await pending).code, 'rejected')
  }
  assert.deepEqual(calls, [])
})

test('each allowed query passes one absolute path, its exact argument array and fixed options', async () => {
  const env = Object.freeze({ Path: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1' })
  const { calls, exec } = fakeExec(() => exited('{"ok":true}'))
  const read = reader(exec, { env }).read
  for (const [query] of ALLOWED) assert.equal((await read(query)).ok, true, query.kind)

  assert.equal(calls.length, 11)
  calls.forEach((call, i) => {
    assert.equal(call.file, EXE)
    assert.ok(Array.isArray(call.args) && call.args.every((arg) => typeof arg === 'string'))
    assert.deepEqual(call.args, ALLOWED[i]![1], ALLOWED[i]![0].kind)
    assert.ok(!('shell' in call.options), 'no shell key at all')
    assert.deepEqual(call.options, {
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      cwd: HOME,
      encoding: 'utf8',
      env: {
        Path: 'C:\\Windows',
        USERPROFILE: HOME,
        APPDATA: HOME + '\\AppData\\Roaming',
        LOCALAPPDATA: HOME + '\\AppData\\Local',
      },
    })
  })
})

test('the child environment uses the settings read at call time, and the input env is left alone', async () => {
  const env = { Path: 'C:\\Windows', APPDATA: 'E:\\roaming', ORCA_PAIRING_CODE: 'x' }
  const before = { ...env }
  let settings: { orcaDataDir?: string } = {}
  const { calls, exec } = fakeExec()
  const read = reader(exec, { env, settings: () => settings }).read
  await read({ kind: 'bot.list' })
  settings = { orcaDataDir: 'F:\\Orca 데이터' }
  await read({ kind: 'bot.list' })
  assert.equal(calls[0]!.options.env.APPDATA, 'E:\\roaming')
  assert.equal(calls[1]!.options.env.APPDATA, 'F:\\Orca 데이터')
  assert.ok(!('ORCA_PAIRING_CODE' in calls[1]!.options.env))
  assert.deepEqual(env, before)
})

test('the orcaCli setting picks the executable; a wrong one is not_found without running anything', async () => {
  const custom = 'E:\\도구 모음\\orca.exe'
  const { calls, exec } = fakeExec()
  const files = new Set([EXE, custom])
  let settings: { orcaCli?: string } = { orcaCli: custom }
  const read = reader(exec, { isFile: (p) => files.has(p), settings: () => settings }).read
  assert.equal((await read({ kind: 'bot.list' })).ok, true)
  assert.equal(calls[0]!.file, custom)

  settings = { orcaCli: 'E:\\tools\\orca.cmd' }
  const error = errorOf(await read({ kind: 'bot.list' }))
  assert.equal(error.code, 'not_found')
  assert.match(error.message, /orcaCli/)
  assert.equal(calls.length, 1)
})

test('no executable anywhere is not_found and nothing runs', async () => {
  const { calls, exec } = fakeExec()
  const error = errorOf(await reader(exec, { isFile: () => false }).read({ kind: 'bot.list' }))
  assert.equal(error.code, 'not_found')
  assert.deepEqual(calls, [])
})

test('runs one CLI at a time: overlapping reads wait for the one before', async () => {
  let running = 0
  let most = 0
  const started: string[] = []
  const finish: (() => void)[] = []
  const exec: Exec = (_file, args) => {
    running += 1
    most = Math.max(most, running)
    started.push(args[0]!)
    return new Promise((resolve) => {
      finish.push(() => {
        running -= 1
        resolve(exited(`{"from":"${args[0]}"}`))
      })
    })
  }
  const read = reader(exec).read
  const first = read({ kind: 'bot.list' })
  const second = read({ kind: 'automations.list' })
  const third = read({ kind: 'plugin.list' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(started, ['bot'], 'only the first has started')
  finish[0]!()
  assert.deepEqual(await first, { ok: true, data: { from: 'bot' } })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(started, ['bot', 'automations'])
  finish[1]!()
  await new Promise((resolve) => setImmediate(resolve))
  finish[2]!()
  assert.deepEqual(await second, { ok: true, data: { from: 'automations' } })
  assert.deepEqual(await third, { ok: true, data: { from: 'plugin' } })
  assert.equal(most, 1)
})

test('a read that fails does not stop the reads queued after it', async () => {
  let n = 0
  const exec: Exec = async () => {
    n += 1
    if (n === 1) throw new Error('executor broke')
    return exited('[1,2]')
  }
  const read = reader(exec).read
  const [a, b] = await Promise.all([read({ kind: 'bot.list' }), read({ kind: 'bot.list' })])
  assert.equal(errorOf(a).code, 'cli_error')
  assert.deepEqual(b, { ok: true, data: [1, 2] })
})

test('a read whose executor rejects with any value answers a failed Result, and later reads still run', async () => {
  const reasons: unknown[] = [Object.create(null), { toString: () => { throw new Error('no text') } }, null, undefined, 'went away', 7]
  for (const reason of reasons) {
    let n = 0
    const exec: Exec = async () => {
      n += 1
      if (n === 1) throw reason
      return exited('{"n":2}')
    }
    const read = reader(exec).read
    const first = read({ kind: 'bot.list' })
    const queued = read({ kind: 'plugin.list' })
    const [a, b] = await Promise.allSettled([first, queued])
    const later = await Promise.allSettled([read({ kind: 'automations.list' })])
    assert.equal(a.status, 'fulfilled', String(typeof reason))
    assert.equal(b.status, 'fulfilled')
    assert.equal(later[0].status, 'fulfilled')
    if (a.status !== 'fulfilled' || b.status !== 'fulfilled' || later[0].status !== 'fulfilled') return
    const error = errorOf(a.value)
    assert.equal(error.code, 'cli_error')
    assert.ok(error.message.length > 0)
    assert.deepEqual(b.value, { ok: true, data: { n: 2 } })
    assert.deepEqual(later[0].value, { ok: true, data: { n: 2 } })
    assert.equal(n, 3)
  }
})

test('an executor that throws before returning a promise is a failed Result, not a thrown read', async () => {
  let n = 0
  const exec: Exec = (() => {
    n += 1
    if (n === 1) throw Object.create(null)
    return Promise.resolve(exited('[]'))
  }) as Exec
  const read = reader(exec).read
  const [a, b] = await Promise.allSettled([read({ kind: 'bot.list' }), read({ kind: 'bot.list' })])
  assert.equal(a.status, 'fulfilled')
  assert.equal(b.status, 'fulfilled')
  if (a.status === 'fulfilled') assert.equal(errorOf(a.value).code, 'cli_error')
  if (b.status === 'fulfilled') assert.deepEqual(b.value, { ok: true, data: [] })
})

test('ENOENT while the executable is still a file is a working folder failure, not a missing CLI', async () => {
  const spawnFailed: ExecOutcome = { error: { code: 'ENOENT', message: `spawn ${EXE} ENOENT` }, stdout: '', stderr: '' }

  // The executable is still there: the folder the command runs in is what is missing.
  const present = fakeExec(() => spawnFailed)
  const error = errorOf(await reader(present.exec).read({ kind: 'bot.list' }))
  assert.equal(error.code, 'cli_error')
  assert.ok(!error.message.includes('사용자'), error.message)
  assert.ok(error.message.includes('~'), error.message)
  assert.ok(Array.from(error.message).length <= 160)

  // The executable went away between finding it and running it.
  let installed = true
  const gone = fakeExec(() => {
    installed = false
    return spawnFailed
  })
  const missing = errorOf(
    await reader(gone.exec, { isFile: (path) => installed && path === EXE }).read({ kind: 'bot.list' }),
  )
  assert.equal(missing.code, 'not_found')
  assert.equal(gone.calls.length, 1)
})

test('stdout JSON is the data, read as it is', async () => {
  const output = { id: 'local', ok: true, result: { bots: [{ name: 'hub' }] }, _meta: { runtimeId: 'r' } }
  const { exec } = fakeExec(() => exited(JSON.stringify(output, null, 2) + '\n'))
  assert.deepEqual(await reader(exec).read({ kind: 'bot.list' }), { ok: true, data: output })
})

test('classifies failures: bad_output, timeout, runtime_unavailable, cli_error, not_found', async () => {
  const cases: [string, ExecOutcome][] = [
    ['bad_output', exited('Orca CLI 1.4.283\n')],
    ['bad_output', exited('')],
    ['bad_output', { error: { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true, signal: 'SIGTERM', message: 'stdout maxBuffer length exceeded' }, stdout: '{"a":', stderr: '' }],
    ['timeout', { error: { code: null, killed: true, signal: 'SIGTERM', message: 'Command failed' }, stdout: '', stderr: '' }],
    [
      'runtime_unavailable',
      exited(JSON.stringify({ id: 'local', ok: false, error: { code: 'runtime_unavailable', message: "Orca isn't running right now." } }), 1),
    ],
    ['runtime_unavailable', exited(JSON.stringify({ ok: false, error: { code: 'runtime_unavailable', message: 'x' } }), 1)],
    ['cli_error', exited(JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: '--limit takes 1-100' } }), 1)],
    ['cli_error', exited('', 2, 'something broke')],
    ['cli_error', exited('not json', 1)],
    ['cli_error', { error: { code: null, killed: false, signal: 'SIGKILL', message: 'killed' }, stdout: '', stderr: '' }],
    ['not_found', { error: { code: 'ENOENT', message: `spawn ${EXE} ENOENT` }, stdout: '', stderr: '' }],
  ]
  for (const [code, outcome] of cases) {
    // The executable is found, then gone by the time the executor answers (only ENOENT asks).
    let installed = true
    const { exec } = fakeExec(() => {
      installed = false
      return outcome
    })
    const error = errorOf(await reader(exec, { isFile: (path) => installed && path === EXE }).read({ kind: 'bot.list' }))
    assert.equal(error.code, code, JSON.stringify(outcome))
    assert.ok(error.message.length > 0)
  }
})

test('error messages carry the CLI\'s reason with the home folder masked, cut to 160 characters', async () => {
  const cliMessage = `--limit takes 1-100 (${HOME}\\AppData\\Roaming\\orca) ` + 'x'.repeat(300)
  const { exec } = fakeExec(() =>
    exited(JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: cliMessage } }), 1))
  const error = errorOf(await reader(exec).read({ kind: 'bot.list' }))
  assert.equal(error.code, 'cli_error')
  assert.match(error.message, /--limit takes 1-100 \(~\\AppData\\Roaming\\orca\)/)
  assert.ok(!error.message.includes('사용자'))
  assert.equal(Array.from(error.message).length, 160)

  let installed = true
  const spawn = fakeExec(() => {
    installed = false
    return { error: { code: 'ENOENT', message: `spawn ${EXE} ENOENT` }, stdout: '', stderr: '' }
  })
  const missing = errorOf(
    await reader(spawn.exec, { isFile: (path) => installed && path === EXE }).read({ kind: 'bot.list' }),
  )
  assert.equal(missing.code, 'not_found')
  assert.ok(!missing.message.includes('사용자'), missing.message)
  assert.ok(missing.message.includes('~'))

  // Another user's folder with a space in the name is masked whole, not up to the space.
  const other = fakeExec(() => exited('', 1, 'open "' + 'D:' + '\\Users\\' + 'Pat Example\\repo" failed'))
  const masked = errorOf(await reader(other.exec).read({ kind: 'bot.list' }))
  assert.equal(masked.message, 'open "~\\repo" failed')
})

test('an error message masks this computer\'s whole home even when it sits below a user folder', async () => {
  const home = '/' + 'home/' + 'team/Pat Example'
  const { exec } = fakeExec(() => exited('', 1, 'open "' + home + '/repo" failed'))
  const linux = reader(exec, { platform: 'linux', home, env: {}, execPath: '/opt/orca/orca', isFile: () => true })
  const error = errorOf(await linux.read({ kind: 'bot.list' }))
  assert.equal(error.code, 'cli_error')
  assert.equal(error.message, 'open "~/repo" failed')
})

// The real executor against a real child process (Node itself), so the failure shapes the
// classification relies on are the ones Node actually produces.
function nodeRunning(script: string, override: Partial<ExecOptions> = {}): Exec {
  return (_file, _args, options) => execOrca(process.execPath, ['-e', script], { ...options, ...override })
}

function realReader(exec: Exec) {
  return createOrcaReader({ exec, isFile: () => true, execPath: process.execPath, env: process.env })
}

test('real process: JSON on stdout with exit 0 is data', async () => {
  const exec = nodeRunning('process.stdout.write(JSON.stringify({ ok: true, result: [1] }))')
  assert.deepEqual(await realReader(exec).read({ kind: 'bot.list' }), { ok: true, data: { ok: true, result: [1] } })
})

test('real process: the CLI\'s runtime_unavailable JSON with exit 1 is runtime_unavailable', async () => {
  const exec = nodeRunning(
    'console.log(JSON.stringify({ id: "local", ok: false, error: { code: "runtime_unavailable", message: "not running" } })); process.exitCode = 1',
  )
  assert.equal(errorOf(await realReader(exec).read({ kind: 'bot.list' })).code, 'runtime_unavailable')
})

test('real process: a non-zero exit without JSON is cli_error', async () => {
  const exec = nodeRunning('console.error("boom"); process.exit(3)')
  const error = errorOf(await realReader(exec).read({ kind: 'bot.list' }))
  assert.equal(error.code, 'cli_error')
  assert.match(error.message, /boom/)
})

test('real process: running past the time limit is timeout', async () => {
  const exec = nodeRunning('setTimeout(() => {}, 20000)', { timeout: 300 })
  assert.equal(errorOf(await realReader(exec).read({ kind: 'bot.list' })).code, 'timeout')
})

test('real process: output past the size limit is bad_output', async () => {
  const exec = nodeRunning('process.stdout.write("x".repeat(100000)); setTimeout(() => {}, 20000)', { maxBuffer: 1024 })
  assert.equal(errorOf(await realReader(exec).read({ kind: 'bot.list' })).code, 'bad_output')
})

test('real process: an executable that is not there is not_found', async () => {
  const missing = process.execPath + '-missing-' + process.pid
  let ran = false
  const exec: Exec = (_file, args, options) => {
    ran = true
    return execOrca(missing, args, options)
  }
  // Found before the run; after it, the file check looks at the path that was really run.
  const read = createOrcaReader({
    exec,
    isFile: (path) => (ran ? isRegularFile(missing) : path !== missing),
    execPath: process.execPath,
    env: process.env,
  }).read
  assert.equal(errorOf(await read({ kind: 'bot.list' })).code, 'not_found')
})

test('real process: a working folder that is not there is cli_error, not a missing executable', async () => {
  const home = process.cwd() + '-missing-' + process.pid
  const exec: Exec = (_file, args, options) => execOrca(process.execPath, ['-e', ''], options)
  const read = createOrcaReader({ exec, isFile: () => true, execPath: process.execPath, env: process.env, home }).read
  const error = errorOf(await read({ kind: 'bot.list' }))
  assert.equal(error.code, 'cli_error')
  assert.ok(error.message.includes('~'), error.message)
})
