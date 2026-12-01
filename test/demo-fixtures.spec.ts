import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_BASE_TIME,
  SCENARIOS,
  generateFixtures,
  type FixtureFile,
} from '../demo/make-fixtures.ts'
import {
  parseAutomationsList,
  parseBotChats,
  parseBotItemList,
  parseBotItemShow,
  parseBotList,
  parseBotWorkList,
  parseOrchestrationInbox,
  parseOrchestrationWorkerList,
  parseWorktreePs,
  type ParseResult,
  type RawBotItemShow,
} from '../src/model/guards.ts'
import { anonymityTargets, checkAnonymity, readRepoFile, repoRoot } from './guards.ts'

const fixturesDir = join(repoRoot, 'demo', 'fixtures')

function parserForCommand(cmd: string): ((input: unknown) => ParseResult<unknown>) | null {
  if (cmd === 'bot list --json') return parseBotList
  if (cmd.startsWith('bot item list --bot ') && cmd.endsWith(' --json')) return parseBotItemList
  if (cmd.startsWith('bot item show ') && cmd.endsWith(' --json')) return parseBotItemShow
  if (cmd.startsWith('bot work list --bot ') && cmd.endsWith(' --json')) return parseBotWorkList
  if (cmd.startsWith('bot chats --bot ') && cmd.endsWith(' --json')) return parseBotChats
  if (cmd === 'worktree ps --limit 500 --json') return parseWorktreePs
  if (cmd === 'automations list --json') return parseAutomationsList
  if (cmd === 'orchestration inbox --limit 100 --full --json') return parseOrchestrationInbox
  if (cmd === 'orchestration worker-list --limit 100 --json') return parseOrchestrationWorkerList
  return null
}

function loadCommittedFixture(scenario: string): FixtureFile {
  return JSON.parse(readFileSync(join(fixturesDir, `${scenario}.json`), 'utf8')) as FixtureFile
}

function resolveBotPairs(fixture: FixtureFile): { bots: string[]; edges: Map<string, number> } {
  const botsRes = parseBotList(fixture.responses['bot list --json'])
  assert.ok(botsRes.ok)
  const chatToBot = new Map<string, string>()
  const botIdToName = new Map<string, string>()
  for (const bot of botsRes.value.bots) {
    botIdToName.set(bot.id, bot.name)
    const chatsRes = parseBotChats(fixture.responses[`bot chats --bot ${bot.id} --json`])
    assert.ok(chatsRes.ok)
    for (const chat of chatsRes.value.chats) chatToBot.set(chat.id, bot.name)
  }

  const inboxRes = parseOrchestrationInbox(fixture.responses['orchestration inbox --limit 100 --full --json'])
  assert.ok(inboxRes.ok)
  const edges = new Map<string, number>()
  const resolveHandle = (handle: string): string | null => {
    if (!handle.startsWith('orca_session_id:')) return null
    return chatToBot.get(handle.slice('orca_session_id:'.length)) ?? null
  }
  for (const msg of inboxRes.value.messages) {
    const from = resolveHandle(msg.from_handle)
    const to = resolveHandle(msg.to_handle)
    if (!from || !to || from === to) continue
    if (msg.type === 'handoff') {
      const key = `${from}->${to}`
      edges.set(key, (edges.get(key) ?? 0) + 3)
    } else if (msg.type === 'status') {
      const key = `${to}->${from}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  return { bots: botsRes.value.bots.map((b) => b.name), edges }
}

test('generates all 6 scenarios with canonical command keys, 50 bots in large, and total size under 2 MB', () => {
  const generated = generateFixtures(DEFAULT_BASE_TIME)
  const expectedFiles = SCENARIOS.map((s) => `${s}.json`).sort()
  assert.deepEqual(Object.keys(generated).sort(), expectedFiles)

  let totalBytes = 0
  for (const scenario of SCENARIOS) {
    const filePath = join(fixturesDir, `${scenario}.json`)
    totalBytes += statSync(filePath).size
    const fixture = loadCommittedFixture(scenario)
    assert.equal(fixture.baseTime, DEFAULT_BASE_TIME)

    const cmds = Object.keys(fixture.responses)
    for (const cmd of cmds) {
      assert.ok(parserForCommand(cmd) !== null, `${scenario}: unexpected command key ${cmd}`)
    }

    const botList = parseBotList(fixture.responses['bot list --json'])
    assert.ok(botList.ok)
    if (scenario === 'large') assert.equal(botList.value.bots.length, 50)
    else assert.ok(botList.value.bots.length >= 5)

    for (const bot of botList.value.bots) {
      assert.ok(`bot item list --bot ${bot.id} --json` in fixture.responses, `${scenario}: item list for ${bot.name}`)
      assert.ok(`bot work list --bot ${bot.id} --json` in fixture.responses, `${scenario}: work list for ${bot.name}`)
      assert.ok(`bot chats --bot ${bot.id} --json` in fixture.responses, `${scenario}: chats for ${bot.name}`)

      const items = parseBotItemList(fixture.responses[`bot item list --bot ${bot.id} --json`])
      assert.ok(items.ok)
      for (const item of items.value.items) {
        if (item.status === 'needs_you') {
          assert.ok(
            `bot item show ${item.number} --json` in fixture.responses,
            `${scenario}: needs_you item #${item.number} must have bot item show`,
          )
        }
      }
    }

    assert.ok('worktree ps --limit 500 --json' in fixture.responses)
    assert.ok('automations list --json' in fixture.responses)
    assert.ok('orchestration inbox --limit 100 --full --json' in fixture.responses)
    assert.ok('orchestration worker-list --limit 100 --json' in fixture.responses)
  }

  assert.ok(totalBytes < 2 * 1024 * 1024, `total demo fixture size (${totalBytes}) must be < 2 MB`)
})

test('every bot item list counts has done and only sampled keys plus the two inferred status keys', () => {
  // cli-shapes.json: counts.done is always present; canceled, needs_you and planned are optional.
  // in_progress and waiting come with the inferred item statuses (demo/fixtures/README.md).
  const allowed = new Set(['canceled', 'done', 'needs_you', 'planned', 'in_progress', 'waiting'])
  const generated = generateFixtures(DEFAULT_BASE_TIME)
  let checked = 0
  for (const [file, text] of Object.entries(generated)) {
    const fixture = JSON.parse(text) as FixtureFile
    for (const [cmd, resp] of Object.entries(fixture.responses)) {
      if (!cmd.startsWith('bot item list ')) continue
      const counts = (resp as { result: { counts: Record<string, unknown> } }).result.counts
      assert.equal(typeof counts.done, 'number', `${file} :: ${cmd} counts.done`)
      for (const key of Object.keys(counts)) {
        assert.ok(allowed.has(key), `${file} :: ${cmd} unexpected counts key ${key}`)
      }
      checked++
    }
  }
  assert.equal(checked, 5 + 6 + 7 + 5 + 8 + 50)
})

test('worker outcomes are the sampled in_progress or the failed value README lists as inferred', () => {
  const allowed = new Set(['in_progress', 'failed'])
  for (const [file, text] of Object.entries(generateFixtures(DEFAULT_BASE_TIME))) {
    const fixture = JSON.parse(text) as FixtureFile
    const resp = fixture.responses['orchestration worker-list --limit 100 --json'] as {
      result: { workers: Array<{ outcome?: unknown }> }
    }
    for (const worker of resp.result.workers) {
      if ('outcome' in worker) assert.ok(allowed.has(String(worker.outcome)), `${file}: outcome ${String(worker.outcome)}`)
    }
  }
})

test('five topology scenarios express flat, hub, layered, mesh, and isolated structures via inbox edges', () => {
  // flat: no bot-to-bot delegation edges
  const flat = resolveBotPairs(loadCommittedFixture('flat'))
  assert.equal(flat.edges.size, 0)

  // hub: hub delegates to every other bot, and no other bot delegates
  const hub = resolveBotPairs(loadCommittedFixture('hub'))
  assert.ok(hub.bots.includes('hub'))
  const hubChildren = hub.bots.filter((b) => b !== 'hub')
  for (const child of hubChildren) {
    assert.ok((hub.edges.get(`hub->${child}`) ?? 0) >= 3, `hub should delegate to ${child}`)
  }
  for (const key of hub.edges.keys()) {
    assert.ok(key.startsWith('hub->'), `unexpected non-hub edge ${key}`)
  }

  // layered: depth >= 2 chain (hub -> lead -> worker)
  const layered = resolveBotPairs(loadCommittedFixture('layered'))
  const hasDepth2 = [...layered.edges.keys()].some((k1) => {
    const [a, b] = k1.split('->')
    return [...layered.edges.keys()].some((k2) => {
      const [c, d] = k2.split('->')
      return b === c && a !== d && (layered.edges.get(k1) ?? 0) >= 3 && (layered.edges.get(k2) ?? 0) >= 3
    })
  })
  assert.ok(hasDepth2, 'layered should have at least one 2-hop delegation chain')

  // mesh: mutual pairs outnumber one-way pairs
  const mesh = resolveBotPairs(loadCommittedFixture('mesh'))
  let mutualPairs = 0
  let oneWayPairs = 0
  const seen = new Set<string>()
  for (const key of mesh.edges.keys()) {
    const [a, b] = key.split('->')
    const pairKey = [a, b].sort().join('|')
    if (seen.has(pairKey)) continue
    seen.add(pairKey)
    const ab = mesh.edges.get(`${a}->${b}`) ?? 0
    const ba = mesh.edges.get(`${b}->${a}`) ?? 0
    if (ab >= 3 && ba >= 3 && Math.abs(ab - ba) <= Math.max(ab, ba) * 0.3) mutualPairs++
    else oneWayPairs++
  }
  assert.ok(mutualPairs >= 3 && mutualPairs > oneWayPairs, `mesh expected mutuals > oneWay (${mutualPairs} vs ${oneWayPairs})`)

  // isolated: has both connected bots and isolated bots
  const isolated = resolveBotPairs(loadCommittedFixture('isolated'))
  const connected = new Set<string>()
  for (const key of isolated.edges.keys()) {
    const [a, b] = key.split('->')
    connected.add(a)
    connected.add(b)
  }
  const unconnected = isolated.bots.filter((b) => !connected.has(b))
  assert.ok(connected.size >= 2, 'isolated scenario should have connected bots')
  assert.ok(unconnected.length >= 2, 'isolated scenario should have isolated bots')
})

test('demo fixtures include all six needs_you decision cases in both item list and item show', () => {
  const foundList = {
    singleQuestion: false,
    multiQuestion: false,
    noOptions: false,
    optionsNoRecommend: false,
    withRecommend: false,
    multiSelect: false,
  }
  const foundShow = { ...foundList }

  for (const scenario of SCENARIOS) {
    const fixture = loadCommittedFixture(scenario)
    for (const [cmd, resp] of Object.entries(fixture.responses)) {
      if (cmd.startsWith('bot item list ')) {
        const parsed = parseBotItemList(resp)
        assert.ok(parsed.ok)
        for (const item of parsed.value.items) {
          if (item.status !== 'needs_you' || !item.question) continue
          const ds = item.question.decisions
          if (ds.length === 1) foundList.singleQuestion = true
          if (ds.length >= 2) foundList.multiQuestion = true
          for (const d of ds) {
            if (d.replies.length === 0) foundList.noOptions = true
            if (d.replies.length >= 2 && d.replies.every((r) => !r.recommended)) foundList.optionsNoRecommend = true
            if (d.replies.some((r) => r.recommended)) foundList.withRecommend = true
            if (d.multi) foundList.multiSelect = true
          }
        }
      } else if (cmd.startsWith('bot item show ')) {
        const parsed = parseBotItemShow(resp)
        assert.ok(parsed.ok)
        for (const ev of parsed.value.events) {
          const qs = ev.data?.ask?.questions
          if (!qs || qs.length === 0) continue
          if (qs.length === 1) foundShow.singleQuestion = true
          if (qs.length >= 2) foundShow.multiQuestion = true
          for (const q of qs) {
            if (q.options.length === 0) foundShow.noOptions = true
            if (q.options.length >= 2 && q.recommended === null) foundShow.optionsNoRecommend = true
            if (q.recommended !== null) foundShow.withRecommend = true
            if (q.multi) foundShow.multiSelect = true
          }
        }
      }
    }
  }

  for (const [label, ok] of Object.entries(foundList)) {
    assert.equal(ok, true, `bot item list missing needs_you case: ${label}`)
  }
  for (const [label, ok] of Object.entries(foundShow)) {
    assert.equal(ok, true, `bot item show missing needs_you case: ${label}`)
  }
})

test('every response in every demo fixture parses cleanly with guards.ts', () => {
  for (const scenario of SCENARIOS) {
    const fixture = loadCommittedFixture(scenario)
    for (const [cmd, resp] of Object.entries(fixture.responses)) {
      const parse = parserForCommand(cmd)
      assert.ok(parse, `missing parser for ${cmd}`)
      const result = parse(resp)
      assert.equal(result.ok, true, `${scenario} :: ${cmd} failed: ${result.ok ? '' : result.reason}`)
      if (result.ok) assert.equal(result.dropped, 0, `${scenario} :: ${cmd} dropped ${result.dropped}`)
    }
  }
})

type JsonPath = (string | number)[]

function collectPaths(value: unknown, prefix: JsonPath = []): JsonPath[] {
  const out: JsonPath[] = []
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) out.push([...prefix, i], ...collectPaths(value[i], [...prefix, i]))
  } else if (typeof value === 'object' && value !== null) {
    for (const k of Object.keys(value)) {
      out.push([...prefix, k], ...collectPaths((value as Record<string, unknown>)[k], [...prefix, k]))
    }
  }
  return out
}

function mutateAt(root: unknown, path: JsonPath, mode: 'delete' | 'replace', replacement?: unknown): unknown {
  const clone = structuredClone(root)
  let cur: unknown = clone
  for (let i = 0; i < path.length - 1; i++) cur = (cur as Record<string | number, unknown>)[path[i]]
  const last = path[path.length - 1]
  if (mode === 'delete') {
    if (Array.isArray(cur) && typeof last === 'number') cur.splice(last, 1)
    else delete (cur as Record<string, unknown>)[last as string]
  } else {
    ;(cur as Record<string | number, unknown>)[last] = replacement
  }
  return clone
}

/** Command parser plus the path with array indices folded to `[]`, e.g. `parseBotList:result.bots[].name`. */
const normalizedPath = (parse: (input: unknown) => unknown, path: JsonPath) =>
  `${parse.name}:${path.map((p) => (typeof p === 'number' ? '[]' : p)).join('.').replaceAll('.[]', '[]')}`

/** One representative node per normalized path, taken from the first fixture that has it. */
function representativeNodes() {
  const nodes = new Map<string, { scenario: string; parse: (input: unknown) => ParseResult<unknown>; resp: unknown; path: JsonPath }>()
  for (const scenario of SCENARIOS) {
    for (const [cmd, resp] of Object.entries(loadCommittedFixture(scenario).responses)) {
      const parse = parserForCommand(cmd)!
      for (const path of collectPaths(resp)) {
        const key = normalizedPath(parse, path)
        if (!nodes.has(key)) nodes.set(key, { scenario, parse, resp, path })
      }
    }
  }
  return nodes
}

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/**
 * The CLI's `recommended` is an index into that question's options. After parsing, the
 * recommended option must be the one the input pointed at, or none when that option is unusable.
 */
function assertRecommendationsFollowInput(input: unknown, parsed: RawBotItemShow, where: string) {
  const rawEvents = asRecord(asRecord(input)?.result)?.events
  for (const event of parsed.events) {
    const rawEvent = Array.isArray(rawEvents) ? rawEvents.find((e) => asRecord(e)?.id === event.id) : undefined
    const rawQuestions = asRecord(asRecord(asRecord(rawEvent)?.data)?.ask)?.questions
    for (const question of event.data?.ask?.questions ?? []) {
      const rawQuestion = Array.isArray(rawQuestions)
        ? asRecord(rawQuestions.find((q) => asRecord(q)?.prompt === question.prompt))
        : undefined
      const rawOptions = rawQuestion?.options
      const pointed =
        Array.isArray(rawOptions) && typeof rawQuestion?.recommended === 'number'
          ? asRecord(rawOptions[rawQuestion.recommended])?.label
          : undefined
      const expected = typeof pointed === 'string' && pointed !== '' ? pointed : null
      const actual = question.recommended === null ? null : (question.options[question.recommended]?.label ?? '(out of range)')
      assert.equal(actual, expected, `${where}: recommended option of "${question.prompt}"`)
    }
  }
}

test('field mutations over every normalized path of all six fixtures never throw and keep recommendations', () => {
  const nodes = representativeNodes()
  // Paths that only some fixtures have must be in the union, not just what one fixture holds.
  assert.ok(nodes.has('parseBotItemList:result.counts.planned'))
  assert.ok(nodes.has('parseWorktreePs:result.worktrees[].agents[].mainAgent.outcome'))
  assert.equal(new Set([...nodes.values()].map((n) => n.parse)).size, 9, 'all 9 command parsers are mutated')

  const wrongValues: unknown[] = [null, 0, 'bad', true, [], {}]
  for (const [key, { scenario, parse, resp, path }] of nodes) {
    const variants: [string, unknown][] = [
      ['delete', mutateAt(resp, path, 'delete')],
      ...wrongValues.map((bad): [string, unknown] => [`= ${JSON.stringify(bad)}`, mutateAt(resp, path, 'replace', bad)]),
    ]
    for (const [label, input] of variants) {
      const where = `${scenario} ${key} ${label}`
      let result: ParseResult<unknown>
      try {
        result = parse(input)
      } catch (error) {
        assert.fail(`${where} threw: ${String(error)}`)
      }
      assert.equal(typeof result.ok, 'boolean', where)
      if (parse === parseBotItemShow && result.ok) {
        assertRecommendationsFollowInput(input, result.value as RawBotItemShow, where)
      }
    }
  }
})

test('regenerating fixtures via CLI into a temp folder is byte-for-byte identical to committed demo/fixtures/', () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-fixtures-'))
  try {
    execFileSync(process.execPath, [join(repoRoot, 'demo', 'make-fixtures.ts'), dir], { cwd: repoRoot })
    for (const scenario of SCENARIOS) {
      const committed = readFileSync(join(fixturesDir, `${scenario}.json`))
      const fresh = readFileSync(join(dir, `${scenario}.json`))
      assert.equal(Buffer.compare(committed, fresh), 0, `${scenario}.json bytes differ after regeneration`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('anonymityTargets scans all generated demo fixtures and passes cleanly', () => {
  const targets = anonymityTargets()
  for (const scenario of SCENARIOS) {
    assert.ok(targets.includes(`demo/fixtures/${scenario}.json`), `anonymityTargets includes ${scenario}.json`)
  }
  assert.ok(targets.includes('demo/make-fixtures.ts'))
  const violations = targets
    .filter((f) => f.startsWith('demo/'))
    .flatMap((f) => checkAnonymity(f, readRepoFile(f)))
  assert.deepEqual(violations, [])
})
