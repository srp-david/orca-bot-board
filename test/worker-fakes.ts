// Fakes for the worker tests: an `orca` object (OrcaWorkerApi) that records what the worker asks
// of the host, and a Reader that answers from a demo fixture. Every answer and post is checked to
// survive JSON as it is, as Orca requires (docs/design.md 9).
import assert from 'node:assert/strict'
import type { Query } from '../src/reader/allowlist.ts'
import type { Result } from '../src/reader/orca-reader.ts'
import type { FakeClock } from './schedule-fakes.ts'

/** The worker's settings as the manifest declares their defaults. */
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

  const disposable = (drop: () => void) => ({ dispose: drop })

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: [],
    log: (message: string) => logs.push(message),
    host: {
      has: () => true,
      async call(method: string, params?: unknown) {
        calls.push({ method, params })
        return method === 'commands.run' ? { ran: true } : { ok: true }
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
  return {
    orca,
    calls,
    posts,
    logs,
    storage,
    /** A panel request as Orca delivers it; the answer must survive JSON. */
    async request(name: string, input?: unknown) {
      const handler = handlers.get(name)
      if (!handler) throw Object.assign(new Error(`unknown_method: ${name}`), { code: 'unknown_method' })
      const answer = await handler(input, { panel: { id: 'frame-1', surface: 'panel', contributionId: 'board' }, signal })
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
    /** The person changes settings in Orca: each changed key is announced. */
    changeSettings(patch: Record<string, unknown>) {
      values = { ...values, ...patch }
      for (const key of Object.keys(patch)) for (const listener of [...settingsListeners]) listener({ key })
    },
    /** Handlers, commands and subscriptions still registered. */
    registered: () => handlers.size + commands.size + [...events.values()].reduce((n, s) => n + s.size, 0) + settingsListeners.size,
    statusUpdates: () => calls.filter((c) => c.method === 'statusBar.update').map((c) => c.params as { text: string; tone: string; tooltip: string }),
    postsOf: (event: string) => posts.filter((p) => p.event === event).map((p) => p.payload),
  }
}

export type FakeOrca = ReturnType<typeof createFakeOrca>

export type Fixture = { baseTime: number; responses: Record<string, unknown> }

/** The fixture command line a query would print as (demo/fixtures/README.md), ignoring limits. */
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

export type ReaderCall = { query: Query; at: number }

/**
 * A Reader that answers each data query from `fixture`, plugin queries as `plugin`, records every
 * call, and can be made to fail. With `delayMs`, each read takes that long on the fake clock.
 */
export function createFixtureReader(clock: FakeClock, fixture: Fixture, options: { delayMs?: number } = {}) {
  const calls: ReaderCall[] = []
  let failing = false
  let inFlight = 0
  const pluginList: Result = { ok: true, data: { ok: true, result: { plugins: [{ key: 'local.bot-board', status: 'running' }] } } }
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
