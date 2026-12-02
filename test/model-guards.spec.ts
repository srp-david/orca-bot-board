import assert from 'node:assert/strict'
import { test } from 'node:test'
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
} from '../src/model/guards.ts'

const U1 = '00000000-0000-4000-8000-000000000001'
const U2 = '00000000-0000-4000-8000-000000000002'
const U3 = '00000000-0000-4000-8000-000000000003'
const T0 = 1790845200000

const SAMPLE_PAYLOADS: { name: string; parse: (input: unknown) => ParseResult<unknown>; payload: unknown }[] = [
  {
    name: 'bot list',
    parse: parseBotList,
    payload: {
      _meta: { runtimeId: U1 },
      id: U1,
      ok: true,
      result: {
        bots: [
          {
            id: U1,
            name: 'hub',
            agent: 'claude',
            paused: false,
            specialty: 'Coordinates tasks',
            chats: { count: 2, home: true },
            linked: ['chat-1'],
            unknownExtra: 'ignored',
          },
        ],
        unreachable: [],
      },
    },
  },
  {
    name: 'bot item list',
    parse: parseBotItemList,
    payload: {
      ok: true,
      result: {
        botId: U1,
        botName: 'hub',
        counts: { needs_you: 1, waiting: 1 },
        items: [
          {
            uid: U2,
            number: 1,
            status: 'needs_you',
            title: 'Choose deploy window',
            owner: { botId: U1, name: 'hub' },
            chat: { id: U3, kind: 'home', title: 'hub-1' },
            madeBy: null,
            question: {
              eventId: 'ev-1',
              gist: 'Pick window',
              text: 'Which deploy window should we use?',
              decisions: [
                {
                  question: 'Select target environments',
                  multi: true,
                  replies: [
                    { label: 'Staging', detail: 'Integration env', recommended: true },
                    { label: 'Canary', recommended: false },
                  ],
                },
              ],
            },
            wait: null,
            links: [{ kind: 'dispatch', ref: 'ctx_1', state: 'working', title: 'Run checks', active: true }],
            createdAt: T0 - 60000,
            lastActivityAt: T0 - 30000,
            updatedAt: T0 - 30000,
            unknownField: 42,
          },
          {
            uid: U3,
            number: 2,
            status: 'waiting',
            title: 'Await downstream reply',
            owner: { botId: U1, name: 'hub' },
            chat: { id: U3, kind: 'home', title: 'hub-1' },
            madeBy: null,
            question: null,
            wait: { text: 'Waiting for bot-a report', at: T0 - 20000 },
            links: [],
            createdAt: T0 - 90000,
            lastActivityAt: T0 - 10000,
            updatedAt: T0 - 10000,
          },
        ],
      },
    },
  },
  {
    name: 'bot item show',
    parse: parseBotItemShow,
    payload: {
      ok: true,
      result: {
        item: {
          uid: U2,
          number: 1,
          status: 'needs_you',
          title: 'Choose deploy window',
          owner: { botId: U1, name: 'hub' },
          chat: { id: U3, kind: 'home', title: 'hub-1' },
          madeBy: null,
          question: {
            eventId: 'ev-1',
            gist: 'Pick window',
            text: 'Which deploy window should we use?',
            decisions: [
              {
                question: 'Select target environments',
                multi: true,
                replies: [{ label: 'Staging', recommended: true }],
              },
            ],
          },
          wait: null,
          links: [],
          createdAt: T0 - 60000,
          lastActivityAt: T0 - 30000,
          updatedAt: T0 - 30000,
        },
        events: [
          {
            id: 'ev-1',
            kind: 'status',
            at: T0 - 30000,
            actor: { kind: 'bot', botId: U1, chatId: U3 },
            data: {
              from: 'in_progress',
              to: 'needs_you',
              ask: {
                context: 'Deploy schedule context',
                questions: [
                  {
                    prompt: 'Select target environments',
                    multi: true,
                    recommended: 0,
                    options: [{ label: 'Staging', detail: 'Low risk' }],
                  },
                ],
              },
            },
          },
        ],
        nextCursor: 'cursor-1',
      },
    },
  },
  {
    name: 'bot work list',
    parse: parseBotWorkList,
    payload: {
      ok: true,
      result: {
        botName: 'hub',
        items: [
          {
            id: U2,
            dispatchId: 'ctx_1',
            agent: 'claude',
            state: 'working',
            idle: false,
            title: 'Verify checks',
            workspace: 'ws-1',
            startedAt: T0 - 10000,
            source: { source: 'app', title: 'home-1' },
            pr: null,
            server: null,
          },
        ],
        workspaces: [{ id: 'ws-1', name: 'ws-1', agent: 'claude' }],
      },
    },
  },
  {
    name: 'bot chats',
    parse: parseBotChats,
    payload: {
      ok: true,
      result: {
        bot: 'hub',
        chats: [
          {
            id: U3,
            home: true,
            closed: false,
            self: true,
            title: 'hub-1',
            lastActivityAt: T0 - 5000,
            lastAsked: 'Check status',
            lastSaid: 'All checks passed',
          },
        ],
      },
    },
  },
  {
    name: 'worktree ps',
    parse: parseWorktreePs,
    payload: {
      ok: true,
      result: {
        totalCount: 1,
        truncated: false,
        worktrees: [
          {
            worktreeId: 'ws-1',
            displayName: 'hub-1',
            path: '/demo/hub',
            branch: 'branch-1',
            status: 'working',
            bot: 'hub',
            botHome: true,
            lastActivityAt: T0 - 5000,
            isArchived: false,
            preview: 'sensitive terminal preview must be dropped',
            agents: [
              {
                paneKey: 'agent-1',
                orcaSessionId: U3,
                address: `orca_session_id:${U3}`,
                agentType: 'claude',
                state: 'working',
                stateStartedAt: T0 - 20000,
                updatedAt: T0 - 5000,
                displayName: 'agent-1',
                conversationName: 'conv-1',
                taskTitle: 'Review queue',
                interrupted: false,
                hasLivePty: true,
                prompt: 'sensitive prompt must be dropped',
                toolInput: 'sensitive toolInput must be dropped',
                mainAgent: { state: 'working', outcome: 'success', stateStartedAt: T0 - 20000 },
              },
            ],
          },
        ],
      },
    },
  },
  {
    name: 'automations list',
    parse: parseAutomationsList,
    payload: {
      ok: true,
      result: {
        automations: [
          {
            id: U2,
            name: 'auto-1',
            enabled: true,
            bot: { botId: U1, resultsTo: 'home', runsIn: 'ws-1' },
            nextRunAt: T0 + 3600000,
            lastRunAt: T0 - 3600000,
            prompt: 'sensitive prompt must be dropped',
            precheck: { command: 'sensitive precheck', timeoutSeconds: 10 },
          },
        ],
        items: [
          {
            automationId: U2,
            selector: { kind: 'self' },
            usageSummary: { lastRunAt: T0 - 3600000, lastRunStatus: 'completed', totalTokens: 100 },
          },
        ],
        orphanCount: 0,
      },
    },
  },
  {
    name: 'orchestration inbox',
    parse: parseOrchestrationInbox,
    payload: {
      ok: true,
      result: {
        count: 1,
        messages: [
          {
            id: 'msg_1',
            sequence: 10,
            type: 'handoff',
            from_handle: `orca_session_id:${U1}`,
            to_handle: `orca_session_id:${U2}`,
            created_at: '2026-10-01T08:50:00.000Z',
            subject: 'Delegate check',
            body: 'Please verify the module.',
            payload: null,
            thread_id: null,
            priority: 'normal',
            run_id: 'run_1',
          },
        ],
      },
    },
  },
  {
    name: 'orchestration worker-list',
    parse: parseOrchestrationWorkerList,
    payload: {
      ok: true,
      result: {
        scope: { run: 'run_1', source: 'bound' },
        workers: [
          {
            dispatchId: 'ctx_1',
            taskId: 'task_1',
            agent: 'codex',
            state: 'ready',
            liveness: 'live',
            outcome: 'in_progress',
            workspace: 'ws-1',
            terminal: 'structworker:worker-1',
            terminalState: 'active',
            host: 'host-1',
          },
        ],
      },
    },
  },
]

test('parses valid CLI outputs, strips unknown or sensitive fields, and preserves optional inferred fields', () => {
  for (const { name, parse, payload } of SAMPLE_PAYLOADS) {
    const res = parse(payload)
    assert.equal(res.ok, true, `${name} should parse ok`)
    if (res.ok) assert.equal(res.dropped, 0, `${name} should drop 0 records`)
  }

  const bots = parseBotList(SAMPLE_PAYLOADS[0].payload)
  assert.ok(bots.ok)
  assert.equal('unknownExtra' in bots.value.bots[0], false)

  const wt = parseWorktreePs(SAMPLE_PAYLOADS[5].payload)
  assert.ok(wt.ok)
  assert.equal('preview' in wt.value.worktrees[0], false)
  assert.equal('prompt' in wt.value.worktrees[0].agents[0], false)
  assert.equal('toolInput' in wt.value.worktrees[0].agents[0], false)

  const auto = parseAutomationsList(SAMPLE_PAYLOADS[6].payload)
  assert.ok(auto.ok)
  assert.equal('prompt' in auto.value.automations[0], false)
  assert.equal('precheck' in auto.value.automations[0], false)

  const items = parseBotItemList(SAMPLE_PAYLOADS[1].payload)
  assert.ok(items.ok)
  assert.equal(items.value.items[0].question?.decisions[0].multi, true)
  assert.deepEqual(items.value.items[1].wait, { text: 'Waiting for bot-a report', at: T0 - 20000 })
})

test('drops malformed records in list commands and reports dropped count while keeping valid ones', () => {
  const bots = parseBotList({
    ok: true,
    result: {
      bots: [
        { id: U1, name: 'hub', agent: 'claude', paused: false, specialty: 'ok' },
        { id: '', name: 'missing-id' },
        { id: U2, name: 123 },
        null,
      ],
    },
  })
  assert.equal(bots.ok, true)
  if (bots.ok) {
    assert.equal(bots.value.bots.length, 1)
    assert.equal(bots.value.bots[0].name, 'hub')
    assert.equal(bots.dropped, 3)
  }

  const inbox = parseOrchestrationInbox({
    ok: true,
    result: {
      messages: [
        { id: 'msg_1', sequence: 1, type: 'handoff', from_handle: 'a', to_handle: 'b', created_at: '2026-10-01T00:00:00Z' },
        { id: 'msg_2', sequence: 'bad', type: 'handoff', from_handle: 'a', to_handle: 'b', created_at: '2026-10-01T00:00:00Z' },
      ],
    },
  })
  assert.equal(inbox.ok, true)
  if (inbox.ok) {
    assert.equal(inbox.value.messages.length, 1)
    assert.equal(inbox.dropped, 1)
  }
})

test('fails top-level parse when envelope or required root shape is invalid', () => {
  for (const { name, parse } of SAMPLE_PAYLOADS) {
    for (const bad of [null, undefined, 42, 'str', [], {}, { ok: false, result: {} }, { ok: true, result: null }]) {
      const res = parse(bad)
      assert.equal(res.ok, false, `${name} should fail on ${JSON.stringify(bad)}`)
      if (!res.ok) assert.ok(res.reason.length > 0)
    }
  }
})

test('parseBotItemShow fails entire parse if result.item or its required fields are invalid, but drops bad events', () => {
  const base = structuredClone(SAMPLE_PAYLOADS[2].payload) as Record<string, unknown>
  const badItemShow = structuredClone(base) as { result: { item: Record<string, unknown> } }
  delete badItemShow.result.item.number
  assert.equal(parseBotItemShow(badItemShow).ok, false)

  const missingItem = { ok: true, result: { events: [] } }
  assert.equal(parseBotItemShow(missingItem).ok, false)

  const badEventShow = structuredClone(base) as { result: { events: unknown[] } }
  badEventShow.result.events.push({ id: '', kind: 'status', at: 'nope' })
  const res = parseBotItemShow(badEventShow)
  assert.equal(res.ok, true)
  if (res.ok) {
    assert.equal(res.value.events.length, 1)
    assert.equal(res.dropped, 1)
  }
})

/** bot item show sample whose one ask question has the given options and recommended index. */
function itemShowWithAsk(options: unknown[], recommended: unknown): unknown {
  const payload = structuredClone(SAMPLE_PAYLOADS[2].payload) as {
    result: { events: Array<{ data: { ask: { questions: Array<Record<string, unknown>> } } }> }
  }
  const question = payload.result.events[0].data.ask.questions[0]
  question.options = options
  question.recommended = recommended
  return payload
}

function askQuestionOf(res: ReturnType<typeof parseBotItemShow>) {
  assert.equal(res.ok, true)
  if (!res.ok) throw new Error('unreachable')
  const question = res.value.events[0].data?.ask?.questions[0]
  assert.ok(question)
  return { question, dropped: res.dropped }
}

test('bot item show keeps the recommended option when an invalid option before it is dropped', () => {
  const res = parseBotItemShow(itemShowWithAsk([{ label: null }, { label: 'first' }, { label: 'second' }], 1))
  const { question, dropped } = askQuestionOf(res)
  assert.deepEqual(question.options.map((o) => o.label), ['first', 'second'])
  assert.equal(question.recommended, 0)
  assert.equal(dropped, 1)
})

test('bot item show clears the recommendation when the recommended option itself is dropped', () => {
  const res = parseBotItemShow(itemShowWithAsk([{ label: 'first' }, { label: '' }, { label: 'second' }], 1))
  const { question, dropped } = askQuestionOf(res)
  assert.deepEqual(question.options.map((o) => o.label), ['first', 'second'])
  assert.equal(question.recommended, null)
  assert.equal(dropped, 1)
})

test('bot item show clears a recommendation that points past the last option', () => {
  const res = parseBotItemShow(itemShowWithAsk([{ label: 'first' }, { label: 'second' }], 2))
  const { question, dropped } = askQuestionOf(res)
  assert.equal(question.recommended, null)
  assert.equal(dropped, 0)
})

test('dropped counts bad records at every depth: items, events, decisions, replies, questions, options', () => {
  const list = structuredClone(SAMPLE_PAYLOADS[1].payload) as { result: { items: Array<Record<string, unknown>> } }
  const decisions = (list.result.items[0].question as { decisions: Array<Record<string, unknown>> }).decisions
  decisions.push({ question: '' }) // bad decision
  ;(decisions[0].replies as unknown[]).push({ label: 7 }) // bad reply
  list.result.items[0].links = [{ kind: 'pr' }] // bad link (no ref)
  list.result.items.push({ uid: '' }) // bad item
  const listRes = parseBotItemList(list)
  assert.equal(listRes.ok, true)
  if (listRes.ok) assert.equal(listRes.dropped, 4)

  const show = itemShowWithAsk([{ label: 'first' }, null], 0) as {
    result: { events: Array<Record<string, unknown> & { data: { ask: { questions: unknown[] } } }> }
  }
  show.result.events[0].data.ask.questions.push({ prompt: 42 }) // bad question
  ;(show.result.events as unknown[]).push({ id: '', kind: 'status', at: 'nope' }) // bad event
  const showRes = parseBotItemShow(show)
  assert.equal(showRes.ok, true)
  if (showRes.ok) assert.equal(showRes.dropped, 3)
})

test('bot item list keeps only known status counts and drops unknown count keys without counting them', () => {
  const payload = structuredClone(SAMPLE_PAYLOADS[1].payload) as { result: Record<string, unknown> }
  payload.result.counts = { done: 0, waiting: 2, extraMetric: 17 }
  const res = parseBotItemList(payload)
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.deepEqual(res.value.counts, { done: 0, waiting: 2 })
  assert.equal(res.dropped, 0, 'an unknown count key is a field, not a record')

  payload.result.counts = { canceled: 1, done: 2, needs_you: 3, planned: 4, in_progress: 5, waiting: 6 }
  const all = parseBotItemList(payload)
  assert.ok(all.ok)
  assert.deepEqual(all.value.counts, { canceled: 1, done: 2, needs_you: 3, planned: 4, in_progress: 5, waiting: 6 })
})

/** Sample payload of `parse` with `value` written at `path` (path starts under `result`). */
function sampleWith(parse: (input: unknown) => ParseResult<unknown>, path: (string | number)[], value: unknown): unknown {
  const sample = SAMPLE_PAYLOADS.find((s) => s.parse === parse)
  assert.ok(sample)
  const payload = structuredClone(sample.payload) as { result: unknown }
  let node = payload.result as Record<string | number, unknown>
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>
  node[path[path.length - 1]] = value
  return payload
}

function readAt(value: unknown, path: (string | number)[]): unknown {
  let node = value
  for (const key of path) node = (node as Record<string | number, unknown> | null)?.[key]
  return node
}

/**
 * One single (non-list) nested record: a valid object, and an object of the same kind whose
 * required key is missing or mistyped. `out` is where the record lands in the parsed value.
 */
const SINGLE_RECORDS: {
  name: string
  parse: (input: unknown) => ParseResult<unknown>
  at: (string | number)[]
  out: (string | number)[]
  valid: unknown
  broken: unknown
}[] = [
  { name: 'bot item list item.owner', parse: parseBotItemList, at: ['items', 0, 'owner'], out: ['items', 0, 'owner'], valid: { botId: U1, name: 'hub' }, broken: { botId: null, name: 'hub' } },
  { name: 'bot item list item.chat', parse: parseBotItemList, at: ['items', 0, 'chat'], out: ['items', 0, 'chat'], valid: { id: U3, kind: 'home', title: 'hub-1' }, broken: { id: '', kind: 'home', title: 'hub-1' } },
  { name: 'bot item list item.madeBy', parse: parseBotItemList, at: ['items', 0, 'madeBy'], out: ['items', 0, 'madeBy'], valid: { botId: U1, name: 'hub' }, broken: { name: 'hub' } },
  { name: 'bot item list item.question', parse: parseBotItemList, at: ['items', 0, 'question'], out: ['items', 0, 'question'], valid: { eventId: 'ev-1', text: 'Pick one?', gist: 'Pick', decisions: [] }, broken: { eventId: null, text: 'Pick one?', gist: 'Pick', decisions: [] } },
  { name: 'bot item list item.wait', parse: parseBotItemList, at: ['items', 1, 'wait'], out: ['items', 1, 'wait'], valid: { text: 'Waiting for bot-a', at: T0 }, broken: { text: 'Waiting for bot-a' } },
  { name: 'bot item show item.question', parse: parseBotItemShow, at: ['item', 'question'], out: ['item', 'question'], valid: { eventId: 'ev-1', text: 'Pick one?', gist: 'Pick', decisions: [] }, broken: { eventId: null, text: 'Pick one?', gist: 'Pick', decisions: [] } },
  { name: 'bot item show item.owner', parse: parseBotItemShow, at: ['item', 'owner'], out: ['item', 'owner'], valid: { botId: U1, name: 'hub' }, broken: { botId: 7, name: 'hub' } },
  { name: 'bot item show events[].actor', parse: parseBotItemShow, at: ['events', 0, 'actor'], out: ['events', 0, 'actor'], valid: { kind: 'bot', botId: U1, chatId: U3 }, broken: { kind: null, botId: U1, chatId: U3 } },
  { name: 'bot item show events[].data.ask', parse: parseBotItemShow, at: ['events', 0, 'data', 'ask'], out: ['events', 0, 'data', 'ask'], valid: { context: 'ctx', questions: [] }, broken: { context: 5, questions: [] } },
  { name: 'bot work list items[].source', parse: parseBotWorkList, at: ['items', 0, 'source'], out: ['items', 0, 'source'], valid: { source: 'app', title: 'home-1' }, broken: { source: '', title: 'home-1' } },
  { name: 'worktree ps agents[].mainAgent', parse: parseWorktreePs, at: ['worktrees', 0, 'agents', 0, 'mainAgent'], out: ['worktrees', 0, 'agents', 0, 'mainAgent'], valid: { state: 'working', outcome: null, stateStartedAt: T0 }, broken: { state: null, outcome: 'success' } },
  { name: 'automations list automations[].bot', parse: parseAutomationsList, at: ['automations', 0, 'bot'], out: ['automations', 0, 'bot'], valid: { botId: U1 }, broken: { botId: null } },
]

for (const { name, parse, at, out, valid, broken } of SINGLE_RECORDS) {
  test(`dropped counts a broken single record (${name}) but not a valid or null one`, () => {
    const parsedRecord = (value: unknown) => {
      const res = parse(sampleWith(parse, at, value))
      assert.equal(res.ok, true, `${name} parses`)
      if (!res.ok) throw new Error('unreachable')
      return { record: readAt(res.value, out), dropped: res.dropped }
    }

    const ok = parsedRecord(valid)
    assert.notEqual(ok.record, null, 'valid record is kept')
    assert.equal(ok.dropped, 0, 'valid record is not counted')

    assert.deepEqual(parsedRecord(null), { record: null, dropped: 0 }, 'null record is absent, not dropped')

    assert.deepEqual(parsedRecord(broken), { record: null, dropped: 1 }, 'broken record is dropped and counted')
  })
}

test('treats missing or mistyped optional inferred fields (multi, wait) as absent without failing', () => {
  const payload = structuredClone(SAMPLE_PAYLOADS[1].payload) as {
    result: { items: Array<Record<string, unknown>> }
  }
  const q = payload.result.items[0].question as { decisions: Array<Record<string, unknown>> }
  q.decisions[0].multi = 'yes'
  payload.result.items[1].wait = { text: 123, at: T0 }

  const res = parseBotItemList(payload)
  assert.equal(res.ok, true)
  if (res.ok) {
    assert.equal(res.value.items[0].question?.decisions[0].multi, false)
    assert.equal(res.value.items[1].wait, null)
  }
})

function collectPaths(value: unknown, prefix: (string | number)[] = []): (string | number)[][] {
  const paths: (string | number)[][] = []
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      paths.push([...prefix, i], ...collectPaths(value[i], [...prefix, i]))
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value)) {
      paths.push([...prefix, key], ...collectPaths((value as Record<string, unknown>)[key], [...prefix, key]))
    }
  }
  return paths
}

function mutateAt(root: unknown, path: (string | number)[], mode: 'delete' | 'replace', replacement?: unknown): unknown {
  const copy = structuredClone(root)
  let cur: unknown = copy
  for (let i = 0; i < path.length - 1; i++) {
    cur = (cur as Record<string | number, unknown>)[path[i]]
  }
  const last = path[path.length - 1]
  if (mode === 'delete') {
    if (Array.isArray(cur) && typeof last === 'number') cur.splice(last, 1)
    else delete (cur as Record<string, unknown>)[last as string]
  } else {
    ;(cur as Record<string | number, unknown>)[last] = replacement
  }
  return copy
}

test('never throws when any field in any CLI payload is deleted or replaced with wrong types', () => {
  const wrongValues: unknown[] = [null, 0, -1, Number.NaN, '', 'wrong', true, [], {}]
  let totalChecked = 0
  for (const { name, parse, payload } of SAMPLE_PAYLOADS) {
    const paths = collectPaths(payload)
    assert.ok(paths.length > 5, `${name} should have nested paths`)
    for (const path of paths) {
      const delRes = parse(mutateAt(payload, path, 'delete'))
      assert.equal(typeof delRes.ok, 'boolean', `${name} delete ${path.join('.')}`)
      totalChecked++
      for (const bad of wrongValues) {
        const repRes = parse(mutateAt(payload, path, 'replace', bad))
        assert.equal(typeof repRes.ok, 'boolean', `${name} replace ${path.join('.')}`)
        totalChecked++
      }
    }
  }
  assert.ok(totalChecked > 1000)
})

test('keeps a decision reply detail only when it is a string, and has no detail key otherwise', () => {
  const items = parseBotItemList(SAMPLE_PAYLOADS[1].payload)
  assert.ok(items.ok)
  const replies = items.value.items[0].question?.decisions[0].replies
  assert.deepEqual(replies, [
    { label: 'Staging', detail: 'Integration env', recommended: true },
    { label: 'Canary', recommended: false },
  ])
  assert.equal(Object.hasOwn(replies![1], 'detail'), false)

  const payload = structuredClone(SAMPLE_PAYLOADS[1].payload) as {
    result: { items: Array<{ question: { decisions: Array<{ replies: Array<Record<string, unknown>> }> } }> }
  }
  payload.result.items[0].question.decisions[0].replies[0].detail = 42
  const mistyped = parseBotItemList(payload)
  assert.ok(mistyped.ok)
  assert.equal(Object.hasOwn(mistyped.value.items[0].question!.decisions[0].replies[0], 'detail'), false)
})

test('reads a waiting item wait as the measured { text, at } shape and drops the old note shape', () => {
  const payload = structuredClone(SAMPLE_PAYLOADS[1].payload) as { result: { items: Array<Record<string, unknown>> } }
  payload.result.items[1].wait = { note: 'Waiting for bot-a report' }
  const res = parseBotItemList(payload)
  assert.ok(res.ok)
  assert.equal(res.value.items[1].wait, null)
  assert.equal(res.dropped, 1)
})

function workerWith(attention: unknown) {
  const res = parseOrchestrationWorkerList({ ok: true, result: { workers: [{ dispatchId: 'ctx_1', state: 'ready', attention }] } })
  assert.ok(res.ok)
  return { attention: res.value.workers.map((w) => w.attention), dropped: res.dropped }
}

test("a worker's attention is read as words or as records, and is empty when there is none", () => {
  assert.deepEqual(workerWith(undefined), { attention: [[]], dropped: 0 })
  assert.deepEqual(workerWith(null), { attention: [[]], dropped: 0 })
  assert.deepEqual(workerWith('failed'), { attention: [[]], dropped: 0 }, 'not a list')
  assert.deepEqual(workerWith(['worker_failed', 'idle']), { attention: [['worker_failed', 'idle']], dropped: 0 })
  assert.deepEqual(workerWith([{ kind: 'stop', code: 'E1', reason: 'interrupted', message: 'it ended', other: 'secret' }]), {
    attention: [['stop', 'E1', 'interrupted', 'it ended']], dropped: 0,
  })
})

test('an attention entry with nothing to read is dropped and counted, and the worker stays', () => {
  assert.deepEqual(workerWith([7, null, {}, { code: 7 }, '', { message: 'timeout' }]), { attention: [['timeout']], dropped: 5 })
})
