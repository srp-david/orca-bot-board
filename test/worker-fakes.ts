// Every answer and post is checked to survive JSON as it is, as Orca requires (docs/design.md 9).
import assert from 'node:assert/strict'
import type { AvatarsStore, BotAvatarMeta } from '../src/avatars.ts'
import type { RawInput } from '../src/model/snapshot.ts'
import type { Query } from '../src/reader/allowlist.ts'
import type { Result } from '../src/reader/orca-reader.ts'
import type { FakeClock } from './schedule-fakes.ts'

export const MANIFEST_DEFAULTS: Record<string, unknown> = {
  language: 'ko',
  visibleSeconds: 20,
  backgroundSeconds: 60,
  staleNeedsYouMinutes: 30,
  notifyStaleDecisions: false,
  correlateItems: false,
  animations: 'system',
  demoData: false,
  orcaCli: '',
  orcaDataDir: '',
}

const sameAfterJson = (value: unknown, what: string) => {
  assert.deepEqual(JSON.parse(JSON.stringify(value) ?? 'null'), value ?? null, `${what} survives JSON`)
}

type Handler = (input: unknown, context: unknown) => unknown

export function createFakeOrca(settings: Record<string, unknown> = {}) {
  const calls: { method: string; params: unknown }[] = []
  const posts: { event: string; payload: unknown }[] = []
  const logs: string[] = []
  const handlers = new Map<string, Handler>()
  const commands = new Map<string, (args: unknown, ctx: unknown) => unknown>()
  const events = new Map<string, Set<(payload: unknown) => unknown>>()
  const settingsListeners = new Set<(change: { key: string }) => void>()
  const storage = new Map<string, unknown>()
  let values: Record<string, unknown> = { ...MANIFEST_DEFAULTS, ...settings }

  const answers: Record<string, unknown> = {
    'commands.run': { ran: true },
    'workspace.list': { workspaces: [], truncated: false },
    'workspace.open': { opened: true },
    'terminal.focus': { focused: true },
  }
  const notOffered = new Set<string>()

  const disposable = (drop: () => void) => ({ dispose: drop })

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: [],
    log: (message: string) => logs.push(message),
    host: {
      has: (method: string) => !notOffered.has(method),
      async call(method: string, params?: unknown) {
        calls.push({ method, params })
        return await (answers[method] ?? { ok: true })
      },
    },
    panels: {
      handle(name: string, handler: Handler) {
        handlers.set(name, handler)
        return disposable(() => handlers.delete(name))
      },
      post(event: string, payload: unknown) {
        sameAfterJson(payload, `post ${event}`)
        posts.push({ event, payload })
      },
    },
    commands: {
      register(id: string, handler: (args: unknown, ctx: unknown) => unknown) {
        commands.set(id, handler)
        return disposable(() => commands.delete(id))
      },
    },
    events: {
      on(event: string, handler: (payload: unknown) => unknown) {
        const set = events.get(event) ?? new Set()
        set.add(handler)
        events.set(event, set)
        return disposable(() => set.delete(handler))
      },
    },
    hooks: { on: () => disposable(() => undefined) },
    storage: {
      get: async (key: string) => (storage.has(key) ? structuredClone(storage.get(key)) : null),
      set: async (key: string, value: unknown) => void storage.set(key, structuredClone(value)),
      delete: async (key: string) => void storage.delete(key),
      keys: async () => [...storage.keys()],
      onDidChange: () => disposable(() => undefined),
    },
    settings: {
      async get(key?: string) {
        calls.push({ method: 'settings.get', params: undefined })
        return key === undefined ? { ...values } : values[key]
      },
      set: async () => undefined,
      onDidChange(listener: (change: { key: string }) => void) {
        settingsListeners.add(listener)
        return disposable(() => settingsListeners.delete(listener))
      },
    },
    secrets: { get: async () => null, set: async () => undefined, delete: async () => undefined },
  }

  const signal = new AbortController().signal
  const handle = async (name: string, input?: unknown) => {
    const handler = handlers.get(name)
    if (!handler) throw Object.assign(new Error(`unknown_method: ${name}`), { code: 'unknown_method' })
    return await handler(input, { panel: { id: 'frame-1', surface: 'panel', contributionId: 'board' }, signal })
  }
  return {
    orca,
    calls,
    /** What host calls answer, or resolve to, by method. */
    answers,
    notOffered,
    posts,
    logs,
    storage,
    handle,
    async request(name: string, input?: unknown) {
      const answer = await handle(name, input)
      sameAfterJson(answer, `answer of ${name}`)
      return answer
    },
    async command(id: string) {
      const handler = commands.get(id)
      if (!handler) throw new Error(`no command ${id}`)
      return await handler(undefined, { signal })
    },
    async emit(event: string, payload: unknown) {
      for (const handler of events.get(event) ?? []) await handler(payload)
    },
    changeSettings(patch: Record<string, unknown>) {
      values = { ...values, ...patch }
      for (const key of Object.keys(patch)) for (const listener of [...settingsListeners]) listener({ key })
    },
    registered: () => handlers.size + commands.size + [...events.values()].reduce((n, s) => n + s.size, 0) + settingsListeners.size,
    callsOf: (...methods: string[]) => calls.filter((c) => methods.includes(c.method)),
    statusUpdates: () => calls.filter((c) => c.method === 'statusBar.update').map((c) => c.params as { text: string; tone: string; tooltip: string }),
    postsOf: (event: string) => posts.filter((p) => p.event === event).map((p) => p.payload),
  }
}

export type FakeOrca = ReturnType<typeof createFakeOrca>

export type Fixture = { baseTime: number; responses: Record<string, unknown> }

function responseFor(fixture: Fixture, query: Query): unknown {
  const r = fixture.responses
  const prefixed = (prefix: string) => Object.keys(r).find((k) => k.startsWith(prefix))
  switch (query.kind) {
    case 'bot.list': return r['bot list --json']
    case 'bot.item.list': return r[`bot item list --bot ${query.bot} --json`]
    case 'bot.item.show': return r[`bot item show ${query.item} --json`]
    case 'bot.work.list': return r[`bot work list --bot ${query.bot} --json`]
    case 'bot.chats': return r[`bot chats --bot ${query.bot} --json`]
    case 'worktree.ps': return r[prefixed('worktree ps ') ?? '']
    case 'automations.list': return r['automations list --json']
    case 'orchestration.inbox': return r[prefixed('orchestration inbox ') ?? '']
    case 'orchestration.workerList': return r[prefixed('orchestration worker-list') ?? '']
    default: return undefined
  }
}

/** Avatars without a disk: `metas` are what the next sync finds, `pictures` the pictures by key. */
export function createFakeAvatars(metas: Record<string, BotAvatarMeta> = {}, pictures: Record<string, string> = {}) {
  const synced: RawInput[] = []
  const asked: (readonly string[])[] = []
  let current: ReadonlyMap<string, BotAvatarMeta> = new Map()
  const fake = {
    metas,
    synced,
    asked,
    /** What the next sync or get waits for. */
    hold: null as Promise<unknown> | null,
    async sync(raw: RawInput) {
      synced.push(raw)
      await fake.hold
      current = new Map(Object.entries(fake.metas))
    },
    current: () => current,
    async get(keys: readonly string[]) {
      asked.push(keys)
      await fake.hold
      return Object.fromEntries(keys.map((key) => [key, pictures[key] ?? null]))
    },
  }
  return fake satisfies AvatarsStore
}

export type FakeAvatars = ReturnType<typeof createFakeAvatars>

type FixtureWorktree = { path: string; botHome: boolean; agents: { paneKey: string }[] }

export function worktreesOf(fixture: Fixture): FixtureWorktree[] {
  const command = Object.keys(fixture.responses).find((k) => k.startsWith('worktree ps '))!
  return (fixture.responses[command] as { result: { worktrees: FixtureWorktree[] } }).result.worktrees
}

/** A `workspace.list` answer with a workspace at each path, `list-0` first. */
export const workspaceList = (paths: string[]) => ({
  workspaces: paths.map((path, i) => ({ id: `list-${i}`, kind: 'worktree', name: 'ws', path, branch: null, hostId: null })),
  truncated: false,
})

export type ReaderCall = { query: Query; at: number }

export function createFixtureReader(clock: FakeClock, fixture: Fixture, options: { delayMs?: number } = {}) {
  const calls: ReaderCall[] = []
  let failing = false
  let inFlight = 0
  const pluginList: Result = { ok: true, data: { ok: true, result: { plugins: [{ pluginKey: 'local.bot-board', status: 'running' }] } } }
  return {
    calls,
    inFlight: () => inFlight,
    failAll(on: boolean) {
      failing = on
    },
    async read(query: Query): Promise<Result> {
      calls.push({ query, at: clock.now() })
      inFlight++
      try {
        if (options.delayMs !== undefined) await new Promise<void>((resolve) => clock.setTimeout(resolve, options.delayMs!))
        if (query.kind === 'plugin.list') return pluginList
        if (query.kind === 'plugin.open') return { ok: true, data: { ok: true, result: {} } }
        if (failing) return { ok: false, error: { code: 'runtime_unavailable', message: 'orca could not reach the running Orca app' } }
        const data = responseFor(fixture, query)
        return data === undefined ? { ok: false, error: { code: 'cli_error', message: 'not in the fixture' } } : { ok: true, data }
      } finally {
        inFlight--
      }
    },
  }
}
