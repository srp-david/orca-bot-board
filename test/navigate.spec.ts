import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawWorker, RawWorktree } from '../src/model/guards.ts'
import { agentKey, type RawInput } from '../src/model/snapshot.ts'
import { createNavigator, findHomeWorkspace, normalizePath } from '../src/navigate.ts'

test('AC-4: on Windows separators, case, a trailing separator, `.` and `..` make no difference', () => {
  const path = 'C:\\demo\\Bots\\a'
  const same = ['C:\\demo\\Bots\\a\\', 'c:/demo/bots/a', 'c:/DEMO/bots/A/', 'C:\\demo\\.\\Bots\\x\\..\\a', 'C:/demo//bots\\a//']
  for (const other of same) assert.equal(normalizePath(other, 'win32'), normalizePath(path, 'win32'), other)
  const others = ['D:\\demo\\Bots\\a', 'C:\\demo\\Bots\\ab', 'C:\\demo\\Bots', 'C:\\demo\\Bots\\a\\b']
  for (const other of others) assert.notEqual(normalizePath(other, 'win32'), normalizePath(path, 'win32'), other)
})

test('AC-4: on Windows a drive root and a network share keep what tells them apart', () => {
  assert.equal(normalizePath('C:/', 'win32'), normalizePath('c:\\', 'win32'))
  assert.notEqual(normalizePath('C:', 'win32'), normalizePath('C:\\', 'win32'), 'the current folder of a drive is not its root')
  assert.equal(normalizePath('//Server/share/a/', 'win32'), normalizePath('\\\\server\\Share\\a', 'win32'))
  assert.equal(normalizePath('//server/share', 'win32'), normalizePath('//server/share/', 'win32'))
  assert.notEqual(normalizePath('//server/share/a', 'win32'), normalizePath('/server/share/a', 'win32'))
})

test('AC-4: on POSIX only slashes and a trailing slash make no difference; case and backslashes do', () => {
  for (const platform of ['linux', 'darwin'] as const) {
    for (const other of ['/demo/bots/a/', '/demo//bots/a', '/demo/bots/a///']) {
      assert.equal(normalizePath(other, platform), normalizePath('/demo/bots/a', platform), other)
    }
    for (const other of ['/demo/Bots/a', '/demo/bots/A', '/demo/bots\\a', '/demo/bots', 'demo/bots/a']) {
      assert.notEqual(normalizePath(other, platform), normalizePath('/demo/bots/a', platform), other)
    }
    assert.notEqual(normalizePath('/', platform), normalizePath('', platform))
    assert.equal(normalizePath('//', platform), normalizePath('/', platform))
  }
})

const BOT_A = '00000000-0000-4000-8000-00000000000a'
const BOT_B = '00000000-0000-4000-8000-00000000000b'
const HOME_A = 'C:/demo/bots/a'

const read = <T>(data: T) => ({ data, lastOkAt: 1, error: null })
const bot = (id: string, name: string) => ({ id, name, agent: 'claude', paused: false, specialty: '', chats: null })
const worktree = (patch: Partial<RawWorktree>): RawWorktree => ({
  worktreeId: `id::${patch.path}`,
  displayName: 'ws',
  path: '',
  branch: '',
  status: null,
  bot: null,
  botHome: false,
  lastActivityAt: null,
  isArchived: false,
  agents: [],
  ...patch,
})
const rawOf = (worktrees: RawWorktree[], more: Partial<RawInput> = {}): RawInput => ({
  bots: read({ bots: [bot(BOT_A, 'bot-a'), bot(BOT_B, 'bot-b')] }) as unknown as RawInput['bots'],
  worktrees: read({ totalCount: null, truncated: false, worktrees }),
  ...more,
})
const homeOfA = worktree({ bot: 'bot-a', botHome: true, path: HOME_A })

type Answers = Record<string, unknown>

function navigatorOver(answers: Answers, raw: RawInput, platform: NodeJS.Platform = 'win32') {
  const calls: [string, unknown][] = []
  const host = {
    has: (method: string) => Object.hasOwn(answers, method),
    async call(method: string, params?: unknown) {
      calls.push([method, params])
      const answer = answers[method]
      if (answer instanceof Error) throw answer
      return await answer
    },
  }
  return { calls, navigator: createNavigator({ host: host as never, platform, raw: () => raw, live: () => true }) }
}

const OFFLINE = new Error('offline')
const listOf = (...paths: string[]) => ({
  workspaces: paths.map((path, i) => ({ id: `ws-${i}`, kind: 'folder', name: 'x', path, branch: null, hostId: null })),
  truncated: false,
})
const OPENS = { 'workspace.open': { opened: true } }
const TO_A = { kind: 'bot', botId: BOT_A } as const

test('AC-3: a bot goes to the one workspace at its home path, opened by its workspace.list id', async () => {
  const list = listOf('C:\\demo', 'c:\\DEMO\\bots\\A\\', 'C:\\demo\\bots\\a\\b')
  const { calls, navigator } = navigatorOver({ 'workspace.list': list, ...OPENS }, rawOf([homeOfA]))
  assert.deepEqual(await navigator.go(TO_A), { how: 'workspace' })
  assert.deepEqual(calls, [['workspace.list', undefined], ['workspace.open', { workspaceId: 'ws-1' }]])
})

test('AC-3, AC-4: a workspace.list id that equals the worktree id at another path is not the home', async () => {
  const list = { workspaces: [{ id: homeOfA.worktreeId, path: 'C:/demo/other' }], truncated: false }
  const { calls, navigator } = navigatorOver({ 'workspace.list': list, ...OPENS }, rawOf([homeOfA]))
  assert.deepEqual(await navigator.go(TO_A), { how: 'none' })
  assert.deepEqual(calls, [['workspace.list', undefined]])
})

test('AC-3: a home path no workspace has, or more than one has, opens nothing', async () => {
  for (const paths of [[], ['C:/demo/bots/ab'], [HOME_A, 'D:/demo', 'c:\\demo\\bots\\a']]) {
    const { calls, navigator } = navigatorOver({ 'workspace.list': listOf(...paths), ...OPENS }, rawOf([homeOfA]))
    assert.deepEqual(await navigator.go(TO_A), { how: 'none' }, paths.join())
    assert.deepEqual(calls, [['workspace.list', undefined]])
  }
})

test('AC-3: a list cut short still counts when one of what it returned is the home', async () => {
  const { navigator } = navigatorOver({ 'workspace.list': { ...listOf(HOME_A), truncated: true }, ...OPENS }, rawOf([homeOfA]))
  assert.deepEqual(await navigator.go(TO_A), { how: 'workspace' })
})

test('AC-3: the host is not asked when the bot has no home path, or more than one', async () => {
  const raws: RawInput[] = [
    {},
    rawOf([]),
    rawOf([worktree({ bot: 'bot-a', path: HOME_A })]),
    rawOf([{ ...homeOfA, bot: 'bot-b' }]),
    rawOf([{ ...homeOfA, bot: 'nobody' }]),
    rawOf([{ ...homeOfA, isArchived: true }]),
    rawOf([{ ...homeOfA, path: '' }]),
    rawOf([homeOfA, worktree({ bot: BOT_A, botHome: true, path: 'C:/demo/elsewhere' })]),
  ]
  for (const raw of raws) {
    const { calls, navigator } = navigatorOver({ 'workspace.list': listOf(HOME_A, '', '.'), ...OPENS }, raw)
    assert.deepEqual(await navigator.go(TO_A), { how: 'none' })
    assert.deepEqual(calls, [])
  }
  const twice = rawOf([homeOfA, worktree({ bot: 'bot-a', botHome: true, path: 'c:\\demo\\bots\\a' })])
  const { navigator } = navigatorOver({ 'workspace.list': listOf(HOME_A), ...OPENS }, twice)
  assert.deepEqual(await navigator.go(TO_A), { how: 'workspace' }, 'one home listed twice')
})

test('AC-3: an Orca without workspace.list or workspace.open is not asked', async () => {
  for (const answers of [{}, OPENS, { 'workspace.list': listOf(HOME_A) }] as Answers[]) {
    const { calls, navigator } = navigatorOver(answers, rawOf([homeOfA]))
    assert.deepEqual(await navigator.go(TO_A), { how: 'none' })
    assert.deepEqual(calls, [])
  }
})

test('AC-3: a list or an open that fails is nowhere, and does not throw', async () => {
  const unusable = { workspaces: [null, 7, { path: HOME_A }, { id: 1, path: HOME_A }, { id: 'w' }] }
  for (const list of [OFFLINE, undefined, null, { ok: true }, { workspaces: 'x' }, unusable]) {
    const { calls, navigator } = navigatorOver({ 'workspace.list': list, ...OPENS }, rawOf([homeOfA]))
    assert.deepEqual(await navigator.go(TO_A), { how: 'none' })
    assert.equal(calls.length, 1)
  }
  for (const open of [OFFLINE, undefined, { opened: false }]) {
    const { calls, navigator } = navigatorOver({ 'workspace.list': listOf(HOME_A), 'workspace.open': open }, rawOf([homeOfA]))
    assert.deepEqual(await navigator.go(TO_A), { how: 'none' })
    assert.equal(calls.length, 2)
  }
})

test('AC-4: the same home in another case is another folder on POSIX', async () => {
  const raw = rawOf([worktree({ bot: 'bot-a', botHome: true, path: '/demo/bots/a/' })])
  const { calls, navigator } = navigatorOver({ 'workspace.list': listOf('/demo/bots/A', '/demo//bots/a'), ...OPENS }, raw, 'linux')
  assert.deepEqual(await navigator.go(TO_A), { how: 'workspace' })
  assert.deepEqual(calls.at(-1), ['workspace.open', { workspaceId: 'ws-1' }])
})

test('AC-3: findHomeWorkspace is the one workspace at the path, or null', () => {
  const at = (id: string, path: string) => ({ id, path })
  assert.deepEqual(findHomeWorkspace(HOME_A, [at('w1', 'C:/demo'), at('w2', 'c:\\demo\\bots\\A')], 'win32'), at('w2', 'c:\\demo\\bots\\A'))
  assert.equal(findHomeWorkspace(HOME_A, [at('w1', HOME_A), at('w2', 'c:\\demo\\bots\\A')], 'win32'), null)
  assert.equal(findHomeWorkspace(HOME_A, [], 'win32'), null)
  assert.equal(findHomeWorkspace('', [at('w1', ''), at('w2', '.')], 'win32'), null)
})

const agent = (paneKey: string) => ({ paneKey, state: 'working' }) as RawWorktree['agents'][number]
const worker = (dispatchId: string, patch: Partial<RawWorker> = {}): RawWorker => ({
  dispatchId,
  taskId: null,
  agent: null,
  state: 'ready',
  liveness: null,
  outcome: null,
  workspace: null,
  terminal: null,
  terminalState: null,
  host: null,
  ...patch,
})
const work = (id: string, dispatchId: string | null, workspace: string | null) => ({ id, dispatchId, workspace, state: 'working' })
const WS = 'C:/demo/ws-1'
const workspaceOne = worktree({ path: WS, agents: [agent('pane-1')] })
const workersOf = (...workers: RawWorker[]) => ({ workers: read({ workers }) })
const workOf = (...items: ReturnType<typeof work>[]) => ({ work: { [BOT_A]: read({ items }) } }) as unknown as Partial<RawInput>
const toAgent = (kind: 'agent' | 'worker', sourceId: string) => ({ kind: 'agent', key: agentKey(kind, sourceId) }) as const

const LIST = { 'workspace.list': listOf('C:\\demo', 'c:\\demo\\WS-1') }
const FOCUSES = { 'terminal.focus': { focused: true }, ...LIST, ...OPENS }
const OPENED_WS: [string, unknown][] = [['workspace.list', undefined], ['workspace.open', { workspaceId: 'ws-1' }]]
const focusOf = (terminalId: string): [string, unknown] => ['terminal.focus', { terminalId }]

const withTerminal: [string, RawInput, ReturnType<typeof toAgent>, string][] = [
  ['an agent', rawOf([homeOfA, workspaceOne]), toAgent('agent', 'pane-1'), 'pane-1'],
  [
    'a worker',
    rawOf([workspaceOne], workersOf(worker('ctx-0'), worker('ctx-1', { terminal: 'term-1', workspace: workspaceOne.worktreeId }))),
    toAgent('worker', 'ctx-1'),
    'term-1',
  ],
]
for (const [who, raw, target, terminalId] of withTerminal) {
  test(`AC-2: ${who} goes to its terminal, and no workspace is opened then`, async () => {
    const { calls, navigator } = navigatorOver(FOCUSES, raw)
    assert.deepEqual(await navigator.go(target), { how: 'terminal' })
    assert.deepEqual(calls, [focusOf(terminalId)])
  })

  test(`AC-2: ${who} whose terminal is not focused goes to its workspace instead`, async () => {
    for (const focus of [{ focused: false }, OFFLINE, undefined, { ok: true }]) {
      const { calls, navigator } = navigatorOver({ ...FOCUSES, 'terminal.focus': focus }, raw)
      assert.deepEqual(await navigator.go(target), { how: 'workspace' })
      assert.deepEqual(calls, [focusOf(terminalId), ...OPENED_WS])
    }
    const { calls, navigator } = navigatorOver({ ...LIST, ...OPENS }, raw)
    assert.deepEqual(await navigator.go(target), { how: 'workspace' }, 'no terminal.focus in this Orca')
    assert.deepEqual(calls, OPENED_WS)
  })

  test(`AC-2: ${who} with neither its terminal nor exactly one workspace to show goes nowhere`, async () => {
    const focus = { 'terminal.focus': { focused: false } }
    const nowhere: Answers[] = [
      { ...focus, 'workspace.list': listOf('C:/demo'), ...OPENS },
      { ...focus, 'workspace.list': listOf(WS, 'c:\\demo\\ws-1\\'), ...OPENS },
      { ...focus, 'workspace.list': OFFLINE, ...OPENS },
      { ...focus, ...LIST, 'workspace.open': OFFLINE },
    ]
    for (const answers of nowhere) {
      const { calls, navigator } = navigatorOver(answers, raw)
      assert.deepEqual(await navigator.go(target), { how: 'none' })
      assert.deepEqual(calls[0], focusOf(terminalId))
    }
    for (const answers of [{ ...focus, ...LIST }, { ...focus, ...OPENS }, focus]) {
      const { calls, navigator } = navigatorOver(answers, raw)
      assert.deepEqual(await navigator.go(target), { how: 'none' })
      assert.deepEqual(calls, [focusOf(terminalId)], 'what this Orca does not offer is not called')
    }
  })
}

test('AC-2: a worker with no terminal goes to its workspace', async () => {
  const raw = rawOf([workspaceOne], workersOf(worker('ctx-1', { workspace: workspaceOne.worktreeId })))
  const { calls, navigator } = navigatorOver(FOCUSES, raw)
  assert.deepEqual(await navigator.go(toAgent('worker', 'ctx-1')), { how: 'workspace' })
  assert.deepEqual(calls, OPENED_WS)
})

test("AC-2: a worker only in a bot's work goes to its workspace, known by its dispatch id or else its own id", async () => {
  const raw = rawOf([workspaceOne], workOf(work('work-1', 'ctx-1', workspaceOne.worktreeId), work('work-2', null, workspaceOne.worktreeId)))
  for (const sourceId of ['ctx-1', 'work-2']) {
    const { calls, navigator } = navigatorOver(FOCUSES, raw)
    assert.deepEqual(await navigator.go(toAgent('worker', sourceId)), { how: 'workspace' }, sourceId)
    assert.deepEqual(calls, OPENED_WS)
  }
})

test('AC-2: a worker whose workspace is no worktree goes nowhere', async () => {
  for (const workspace of [null, 'ws-unknown', WS]) {
    const raw = rawOf([workspaceOne], { ...workersOf(worker('ctx-1', { workspace })), ...workOf(work('work-2', null, workspace)) })
    for (const sourceId of ['ctx-1', 'work-2']) {
      const { calls, navigator } = navigatorOver(FOCUSES, raw)
      assert.deepEqual(await navigator.go(toAgent('worker', sourceId)), { how: 'none' })
      assert.deepEqual(calls, [])
    }
  }
})

test("AC-2: a worker in the worker list is what that list says, not what a bot's work says", async () => {
  const raw = rawOf([workspaceOne], { ...workersOf(worker('ctx-1')), ...workOf(work('work-1', 'ctx-1', workspaceOne.worktreeId)) })
  const { calls, navigator } = navigatorOver(FOCUSES, raw)
  assert.deepEqual(await navigator.go(toAgent('worker', 'ctx-1')), { how: 'none' })
  assert.deepEqual(calls, [])
})

test('AC-2: a key nobody has goes nowhere', async () => {
  const archived = worktree({ path: 'C:/demo/old', isArchived: true, agents: [agent('pane-old')] })
  const raw = rawOf([workspaceOne, archived], workersOf(worker('ctx-1', { terminal: 'term-1' })))
  const unknown = [toAgent('agent', 'pane-9'), toAgent('agent', 'pane-old'), toAgent('agent', 'ctx-1'), toAgent('worker', 'pane-1')]
  for (const target of [...unknown, { kind: 'agent', key: 'pane-1' } as const]) {
    const { calls, navigator } = navigatorOver(FOCUSES, raw)
    assert.deepEqual(await navigator.go(target), { how: 'none' })
    assert.deepEqual(calls, [])
  }
  assert.deepEqual(await navigatorOver(FOCUSES, {}).navigator.go(toAgent('agent', 'pane-1')), { how: 'none' }, 'nothing read yet')
})

test('AC-2: a key that two agents share goes nowhere', async () => {
  const [first, second] = ['pane-k90z', 'pane-12f6a'] as const
  assert.equal(agentKey('agent', first), agentKey('agent', second))
  const raw = rawOf([worktree({ path: WS, agents: [agent(first)] }), worktree({ path: 'C:/demo', agents: [agent(second)] })])
  const { calls, navigator } = navigatorOver(FOCUSES, raw)
  assert.deepEqual(await navigator.go(toAgent('agent', first)), { how: 'none' })
  assert.deepEqual(calls, [])
})

test('AC-2: a pane listed in two workspaces is focused, but neither workspace is opened for it', async () => {
  const raw = rawOf([workspaceOne, worktree({ path: 'C:/demo', agents: [agent('pane-1')] })])
  assert.deepEqual(await navigatorOver(FOCUSES, raw).navigator.go(toAgent('agent', 'pane-1')), { how: 'terminal' })
  const { calls, navigator } = navigatorOver({ ...FOCUSES, 'terminal.focus': { focused: false } }, raw)
  assert.deepEqual(await navigator.go(toAgent('agent', 'pane-1')), { how: 'none' })
  assert.deepEqual(calls, [focusOf('pane-1')])
})

test('AC-3: homeBotIds holds the bots whose home is exactly one workspace of the latest list', async () => {
  const homeOfB = worktree({ bot: BOT_B, botHome: true, path: 'C:/demo/bots/b' })
  const raw = rawOf([homeOfA, homeOfB])
  const answers: Answers = { 'workspace.list': listOf(HOME_A, 'C:/demo', 'C:/demo/BOTS/a'), ...OPENS }
  const { navigator } = navigatorOver(answers, raw)
  assert.deepEqual(navigator.homeBotIds(), new Set(), 'nothing listed yet')
  const cases: [unknown, string[]][] = [
    [listOf(HOME_A, 'C:/demo/bots/b/'), [BOT_A, BOT_B]],
    [listOf(HOME_A, 'C:/demo', 'C:/demo/BOTS/a'), []],
    [{ ...listOf('C:/demo/bots/b'), truncated: true }, [BOT_B]],
    [OFFLINE, []],
    [listOf(HOME_A), [BOT_A]],
    [{ ok: true }, []],
  ]
  for (const [list, expected] of cases) {
    answers['workspace.list'] = list
    await navigator.listWorkspaces()
    assert.deepEqual([...navigator.homeBotIds()], expected)
  }
  answers['workspace.list'] = listOf(HOME_A)
  await navigator.go({ kind: 'bot', botId: BOT_B })
  assert.deepEqual([...navigator.homeBotIds()], [BOT_A], 'a move lists them again')
})

test('AC-3: no bot has a home in an Orca without workspace.list or workspace.open, and it is not asked', async () => {
  const raw = rawOf([homeOfA])
  for (const answers of [{}, OPENS, { 'workspace.list': listOf(HOME_A) }] as Answers[]) {
    const { calls, navigator } = navigatorOver(answers, raw)
    await navigator.listWorkspaces()
    assert.deepEqual([[...navigator.homeBotIds()], calls], [[], []])
  }
})

test('AC-3: of two lists answered out of order, the one asked for later stays', async () => {
  const raw = rawOf([homeOfA])
  const first = Promise.withResolvers<unknown>()
  const second = Promise.withResolvers<unknown>()
  const answers: Answers = { 'workspace.list': first.promise, ...OPENS }
  const { navigator } = navigatorOver(answers, raw)
  const older = navigator.listWorkspaces()
  answers['workspace.list'] = second.promise
  const newer = navigator.listWorkspaces()
  second.resolve(listOf(HOME_A))
  await newer
  first.resolve(listOf())
  assert.deepEqual(await older, await newer)
  assert.deepEqual([...navigator.homeBotIds()], [BOT_A])
})

test('AC-3: a move goes by the list adopted when it opens, though a newer one came right after its own', async () => {
  const first = Promise.withResolvers<unknown>()
  const second = Promise.withResolvers<unknown>()
  const answers: Answers = { 'workspace.list': first.promise, ...OPENS }
  const { calls, navigator } = navigatorOver(answers, rawOf([homeOfA]))
  const moving = navigator.go({ kind: 'bot', botId: BOT_A })
  answers['workspace.list'] = second.promise
  const newer = navigator.listWorkspaces()
  first.resolve(listOf(HOME_A))
  second.resolve(listOf(HOME_A, HOME_A))
  await newer
  assert.deepEqual(await moving, { how: 'none' })
  assert.deepEqual(calls.map(([method]) => method), ['workspace.list', 'workspace.list'])
})

test('AC-5: once no longer live, a move going on asks the host nothing more', async () => {
  const raw = rawOf([workspaceOne])
  const answers: Answers = { 'terminal.focus': { focused: false }, 'workspace.list': LIST['workspace.list'], ...OPENS }
  const steps = Object.keys(answers)
  for (const asked of [0, 1, 2]) {
    const calls: string[] = []
    const host = {
      has: () => true,
      async call(method: string) {
        calls.push(method)
        return answers[method]
      },
    }
    const navigator = createNavigator({ host: host as never, platform: 'win32', raw: () => raw, live: () => calls.length < asked })
    assert.deepEqual(await navigator.go(toAgent('agent', 'pane-1')), { how: 'none' })
    assert.deepEqual(calls, steps.slice(0, asked))
  }
})
