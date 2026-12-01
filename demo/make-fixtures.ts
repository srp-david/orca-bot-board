// Deterministic anonymous demo fixture generator (docs/design.md 12.4).
// Uses a fixed reference timestamp so regenerating demo/fixtures/*.json is byte-for-byte identical.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_BASE_TIME = Date.UTC(2026, 9, 1, 9, 0, 0) // 2026-10-01T09:00:00.000Z

export const SCENARIOS = ['flat', 'hub', 'layered', 'mesh', 'isolated', 'large'] as const
export type ScenarioName = (typeof SCENARIOS)[number]

export type FixtureFile = {
  baseTime: number
  responses: Record<string, unknown>
}

const MIN = 60_000
const HOUR = 60 * MIN

type Provider = 'claude' | 'codex' | 'antigravity'

type DecisionSpec = {
  question: string
  options: { label: string; detail?: string; recommended?: boolean }[]
  multi?: boolean
}

type ItemSpec = {
  bot: string
  status: 'needs_you' | 'in_progress' | 'waiting' | 'planned' | 'done' | 'canceled'
  title: string
  description?: string | null
  doneMeans?: string
  ageMin: number
  waitNote?: string
  workingDispatch?: boolean
  ask?: {
    context: string
    gist: string
    decisions: DecisionSpec[]
  }
}

type MailSpec = {
  from: string // bot name, or raw handle starting with 'run_' or 'structworker:'
  to: string // bot name, or raw handle starting with 'run_'
  type: 'handoff' | 'status' | 'question' | 'worker_done' | 'escalation'
  subject: string
  body: string
  ageMin: number
  priority?: 'high' | 'normal'
}

type AgentSpec = {
  bot: string
  state: 'working' | 'done' | 'blocked'
  taskTitle: string
  ageMin: number
}

type AutomationSpec = {
  name: string
  bot?: string
  enabled: boolean
  lastRunStatus: 'completed' | 'skipped' | 'failed'
  lastRunAgeMin: number
  nextRunInMin: number | null
}

type WorkerSpec = {
  workspace: string
  agent: Provider
  state: 'ready' | 'stopped' | 'succeeded' | 'failed'
  liveness: 'live' | 'exited'
  outcome?: 'in_progress' | 'failed'
  terminal: string
}

type BotDef = {
  name: string
  agent: Provider
  specialty: string
  paused?: boolean
  lastSaid?: string
  extraChats?: number
}

type ScenarioSpec = {
  index: number
  bots: BotDef[]
  items: ItemSpec[]
  mails: MailSpec[]
  agents: AgentSpec[]
  automations: AutomationSpec[]
  workers: WorkerSpec[]
  worktreeLimit?: number
}

class IdGen {
  private readonly base: number
  private seq = 1

  constructor(scenarioIndex: number) {
    this.base = scenarioIndex * 100_000
  }

  uuid(): string {
    const n = this.base + this.seq++
    return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
  }

  token(prefix: string): string {
    const n = this.seq++
    return `${prefix}_${String(this.base + n).padStart(6, '0')}`
  }
}

function envelope(ids: IdGen, runtimeId: string, result: unknown) {
  return {
    _meta: { runtimeId },
    id: ids.uuid(),
    ok: true,
    result,
  }
}

function buildScenario(spec: ScenarioSpec, baseTime: number): FixtureFile {
  const ids = new IdGen(spec.index)
  const runtimeId = ids.uuid()
  const installId = ids.uuid()
  const runId = `run_${String(spec.index).padStart(4, '0')}`

  type BotRecord = BotDef & {
    id: string
    homeChatId: string
    chats: { id: string; home: boolean; title: string }[]
  }

  const botRecords: BotRecord[] = spec.bots.map((def, idx) => {
    const id = ids.uuid()
    const homeChatId = ids.uuid()
    const chats: { id: string; home: boolean; title: string }[] = [
      { id: homeChatId, home: true, title: `${def.name}-1` },
    ]
    const extra = def.extraChats ?? 0
    for (let c = 1; c <= extra; c++) {
      chats.push({ id: ids.uuid(), home: false, title: `chat-${idx * 10 + c}` })
    }
    return { ...def, id, homeChatId, chats }
  })

  const botByName = new Map(botRecords.map((b) => [b.name, b]))
  const responses: Record<string, unknown> = {}

  // 1. bot list --json
  responses['bot list --json'] = envelope(ids, runtimeId, {
    bots: botRecords.map((b) => ({
      agent: b.agent,
      chats: { count: b.chats.length, home: true },
      id: b.id,
      linked: [],
      name: b.name,
      paused: b.paused ?? false,
      specialty: b.specialty,
    })),
    unreachable: [],
  })

  // 2. bot chats --bot <UUID> --json
  for (const b of botRecords) {
    responses[`bot chats --bot ${b.id} --json`] = envelope(ids, runtimeId, {
      bot: b.name,
      chats: b.chats.map((ch, idx) => ({
        closed: false,
        home: ch.home,
        id: ch.id,
        lastActivityAt: baseTime - (idx + 1) * 5 * MIN,
        lastAsked: idx === 0 ? '현재 상태를 요약해 주세요.' : null,
        lastSaid: idx === 0 ? (b.lastSaid ?? '대기 중인 작업을 점검하고 있습니다.') : null,
        self: ch.home,
        title: ch.title,
      })),
    })
  }

  // 3. bot item list --bot <UUID> --json & bot item show <N> --json
  const itemsByBot = new Map<string, Record<string, unknown>[]>()
  for (const b of botRecords) itemsByBot.set(b.name, [])

  let itemNumber = 1
  const workDispatchesByBot = new Map<string, Record<string, unknown>[]>()
  for (const b of botRecords) workDispatchesByBot.set(b.name, [])

  for (const itemSpec of spec.items) {
    const owner = botByName.get(itemSpec.bot)
    if (!owner) throw new Error(`unknown bot in item spec: ${itemSpec.bot}`)
    const num = itemNumber++
    const uid = ids.uuid()
    const createdAt = baseTime - (itemSpec.ageMin + 20) * MIN
    const lastActivityAt = baseTime - itemSpec.ageMin * MIN
    const madeEventId = `ev_${num}_1`
    const lastEventId = itemSpec.ask ? `ev_${num}_2` : madeEventId

    const links: Record<string, unknown>[] = []
    if (itemSpec.workingDispatch) {
      const dispatchId = ids.token('ctx')
      links.push({
        active: true,
        host: null,
        kind: 'dispatch',
        latest: dispatchId,
        name: null,
        pr: null,
        reason: null,
        ref: dispatchId,
        report: null,
        settledAt: null,
        startedAt: createdAt + 2 * MIN,
        state: 'working',
        title: itemSpec.title,
      })
      workDispatchesByBot.get(owner.name)!.push({
        agent: owner.agent,
        dispatchId,
        id: ids.uuid(),
        idle: false,
        pr: null,
        server: null,
        source: { source: 'app', title: owner.chats[0].title },
        startedAt: createdAt + 2 * MIN,
        state: 'working',
        title: itemSpec.title,
        workspace: `${owner.name}-1`,
      })
    }

    const question = itemSpec.ask
      ? {
          decisions: itemSpec.ask.decisions.map((d) => {
            const dec: Record<string, unknown> = {
              question: d.question,
              replies: d.options.map((o) => ({
                label: o.label,
                recommended: o.recommended === true,
              })),
            }
            if (d.multi) dec.multi = true
            return dec
          }),
          eventId: lastEventId,
          gist: itemSpec.ask.gist,
          text: `${itemSpec.ask.context}\n${itemSpec.ask.decisions.map((d) => d.question).join('\n')}`,
        }
      : null

    // Measured shape (#2): `{ text, at }`, `at` being when the wait began.
    const wait =
      itemSpec.status === 'waiting' && itemSpec.waitNote ? { text: itemSpec.waitNote, at: lastActivityAt } : null
    const closedAt = itemSpec.status === 'done' || itemSpec.status === 'canceled' ? lastActivityAt : null

    const itemObj: Record<string, unknown> = {
      chat: { id: owner.homeChatId, kind: 'home', title: owner.chats[0].title },
      closeNote: closedAt ? '요청한 확인을 마쳤습니다.' : null,
      closedAt,
      createdAt,
      description: itemSpec.description ?? '데모 시나리오용 항목입니다.',
      doneMeans: itemSpec.doneMeans ?? '확인 결과가 기록되면 완료합니다.',
      lastActivityAt,
      lastEventId,
      links,
      madeBy: null,
      number: num,
      othersLastEventId: madeEventId,
      owner: { botId: owner.id, name: owner.name },
      question,
      snoozedUntil: null,
      status: itemSpec.status,
      title: itemSpec.title,
      uid,
      updatedAt: lastActivityAt,
      version: itemSpec.ask ? 2 : 1,
      wait,
    }

    itemsByBot.get(owner.name)!.push(itemObj)

    if (itemSpec.status === 'needs_you') {
      const events: Record<string, unknown>[] = [
        {
          actor: { botId: owner.id, chatId: owner.homeChatId, kind: 'bot' },
          at: createdAt,
          data: {
            description: itemObj.description,
            doneMeans: itemObj.doneMeans,
            status: 'in_progress',
            title: itemSpec.title,
          },
          id: madeEventId,
          kind: 'made',
        },
      ]
      if (itemSpec.ask) {
        events.push({
          actor: { botId: owner.id, chatId: owner.homeChatId, kind: 'bot' },
          at: lastActivityAt,
          data: {
            ask: {
              context: itemSpec.ask.context,
              questions: itemSpec.ask.decisions.map((d) => {
                const recIndex = d.options.findIndex((o) => o.recommended === true)
                const qObj: Record<string, unknown> = {
                  options: d.options.map((o) => (o.detail ? { detail: o.detail, label: o.label } : { label: o.label })),
                  prompt: d.question,
                }
                if (recIndex >= 0) qObj.recommended = recIndex
                if (d.multi) qObj.multi = true
                return qObj
              }),
            },
            from: 'in_progress',
            text: question!.text,
            to: 'needs_you',
          },
          id: lastEventId,
          kind: 'status',
        })
      }
      responses[`bot item show ${num} --json`] = envelope(ids, runtimeId, {
        events,
        item: itemObj,
      })
    }
  }

  for (const b of botRecords) {
    const botItems = itemsByBot.get(b.name)!
    // cli-shapes.json always has counts.done; the other keys appear only for statuses in use.
    const counts: Record<string, number> = { done: 0 }
    for (const it of botItems) {
      const st = it.status as string
      counts[st] = (counts[st] ?? 0) + 1
    }
    responses[`bot item list --bot ${b.id} --json`] = envelope(ids, runtimeId, {
      botId: b.id,
      botName: b.name,
      counts,
      items: botItems,
    })

    // 4. bot work list --bot <UUID> --json
    responses[`bot work list --bot ${b.id} --json`] = envelope(ids, runtimeId, {
      botName: b.name,
      items: workDispatchesByBot.get(b.name)!,
      workspaces: [{ agent: b.agent, id: `${b.name}-1`, name: `${b.name}-1` }],
    })
  }

  // 5. worktree ps --limit 500 --json
  const agentsByBot = new Map<string, AgentSpec[]>()
  for (const a of spec.agents) {
    const list = agentsByBot.get(a.bot) ?? []
    list.push(a)
    agentsByBot.set(a.bot, list)
  }

  const worktreeBots =
    spec.worktreeLimit !== undefined ? botRecords.slice(0, spec.worktreeLimit) : botRecords
  let agentSeq = 1
  const worktrees = worktreeBots.map((b, idx) => {
    const wsName = `${b.name}-1`
    const botAgents = agentsByBot.get(b.name) ?? []
    const agents = botAgents.map((a) => {
      const seq = agentSeq++
      const startedAt = baseTime - a.ageMin * MIN
      return {
        activity: {
          clearable: a.state === 'done',
          listed: true,
          sortAt: startedAt,
          status: a.state === 'done' ? 'done' : 'working',
          title: a.taskTitle,
          unread: false,
        },
        address: `orca_session_id:${b.homeChatId}`,
        agentType: b.agent,
        children: [],
        conversationName: `conv-${seq}`,
        displayName: `agent-${seq}`,
        hasLivePty: a.state !== 'done',
        interrupted: false,
        lastAssistantMessage: a.state === 'blocked' ? '권한 확인을 기다리고 있습니다.' : '작업을 진행 중입니다.',
        mainAgent: {
          ...(a.state === 'done' ? { outcome: 'success' } : {}),
          state: a.state === 'done' ? 'done' : 'working',
          stateStartedAt: startedAt,
        },
        orcaSessionId: b.homeChatId,
        paneKey: `agent-${seq}`,
        parentPaneKey: null,
        prompt: 'Demo task prompt',
        state: a.state,
        stateStartedAt: startedAt,
        taskTitle: a.taskTitle,
        toolInput: null,
        toolName: null,
        updatedAt: baseTime - Math.max(1, Math.floor(a.ageMin / 2)) * MIN,
      }
    })
    const hasWorking = botAgents.some((a) => a.state === 'working' || a.state === 'blocked')
    return {
      address: { environment: 'env-1', line: 'line-1', worktree: wsName },
      agents,
      bot: b.name,
      botHome: true,
      branch: `branch-${idx + 1}`,
      childWorktreeIds: [],
      comment: '',
      defaultBranch: idx === 0,
      displayName: wsName,
      environment: { id: 'env-1', name: 'env-1' },
      hasAttachedPty: hasWorking,
      hasHostSidebarActivity: hasWorking,
      hostId: 'host-1',
      isActive: hasWorking,
      isArchived: false,
      isMainWorktree: idx === 0,
      isPinned: false,
      lastActivityAt: baseTime - (idx + 1) * 3 * MIN,
      lastOutputAt: hasWorking ? baseTime - MIN : null,
      linkedGitLabIssue: null,
      linkedGitLabMR: null,
      linkedIssue: null,
      linkedItems: [],
      linkedLinearIssue: null,
      linkedPR: null,
      liveTerminalCount: hasWorking ? 1 : 0,
      parent: null,
      parentWorktreeId: null,
      path: `/demo/${b.name}/${wsName}`,
      preview: '',
      repo: 'repo-1',
      repoId: ids.uuid(),
      sidebarStatus: hasWorking ? 'working' : 'idle',
      sortOrder: idx,
      status: hasWorking ? 'working' : 'active',
      terminalVerdict: hasWorking ? 'live' : 'idle',
      unread: false,
      unverifiableTerminalCount: 0,
      workspaceKind: 'bot',
      workspaceStatus: 'ready',
      worktreeId: wsName,
    }
  })

  responses['worktree ps --limit 500 --json'] = envelope(ids, runtimeId, {
    hostScope: { hostIds: ['host-1'], omittedHostIds: [] },
    installationId: installId,
    totalCount: worktrees.length,
    truncated: false,
    worktrees,
  })

  // 6. automations list --json
  const autoRows: Record<string, unknown>[] = []
  const autoItems: Record<string, unknown>[] = []
  for (const autoSpec of spec.automations) {
    const autoId = ids.uuid()
    const targetBot = autoSpec.bot ? botByName.get(autoSpec.bot) : undefined
    const lastRunAt = baseTime - autoSpec.lastRunAgeMin * MIN
    const nextRunAt = autoSpec.nextRunInMin !== null ? baseTime + autoSpec.nextRunInMin * MIN : null

    const row: Record<string, unknown> = {
      agentId: targetBot?.agent ?? 'claude',
      baseBranch: null,
      createdAt: baseTime - 7 * 24 * HOUR,
      dtstart: baseTime - 7 * 24 * HOUR,
      enabled: autoSpec.enabled,
      executionTargetId: targetBot ? `${targetBot.name}-1` : 'ws-1',
      executionTargetType: 'workspace',
      id: autoId,
      lastRunAt,
      launchSetup: {},
      missedRunGraceMinutes: 15,
      missedRunPolicy: 'run_next',
      name: autoSpec.name,
      nextRunAt,
      precheck: null,
      projectId: '',
      prompt: 'Run scheduled demo verification',
      reuseSession: false,
      rrule: 'FREQ=HOURLY;INTERVAL=2',
      runContext: null,
      schedulerOwner: 'local',
      sourceContext: null,
      timezone: 'UTC',
      updatedAt: lastRunAt,
      workspaceId: targetBot ? `${targetBot.name}-1` : 'ws-1',
      workspaceMode: 'reuse',
    }
    if (targetBot) {
      row.bot = {
        botId: targetBot.id,
        chat: {
          homeIfGone: true,
          sessionId: targetBot.homeChatId,
          title: targetBot.chats[0].title,
        },
        resultsTo: 'chat',
        runsIn: 'workspace',
      }
    }
    autoRows.push(row)
    autoItems.push({
      automationId: autoId,
      selector: { kind: 'self' },
      usageSummary: {
        cacheTokens: 0,
        estimatedCostUsd: null,
        inputTokens: 1200,
        knownRuns: 4,
        lastRunAt,
        lastRunListedAt: lastRunAt,
        lastRunStatus: autoSpec.lastRunStatus,
        outputTokens: 350,
        reasoningOutputTokens: 0,
        totalTokens: 1550,
        unavailableRuns: 0,
      },
    })
  }

  responses['automations list --json'] = envelope(ids, runtimeId, {
    automations: autoRows,
    items: autoItems,
    orphanCount: 0,
  })

  // 7. orchestration inbox --limit 100 --full --json
  const resolvePartyHandle = (ref: string): string => {
    const b = botByName.get(ref)
    return b ? `orca_session_id:${b.homeChatId}` : ref
  }

  const messages = spec.mails.map((m, idx) => {
    const at = new Date(baseTime - m.ageMin * MIN).toISOString()
    return {
      body: m.body,
      created_at: at,
      delivered_at: at,
      delivery_contract: 'standard',
      from_handle: resolvePartyHandle(m.from),
      id: `msg_${String(spec.index * 1000 + idx + 1).padStart(6, '0')}`,
      payload: null,
      pointer_enter_pending: 0,
      pointer_process_incarnation: null,
      pointer_pty_id: null,
      priority: m.priority ?? 'normal',
      read: 1,
      run_id: runId,
      sender_pane_key: null,
      sequence: idx + 1,
      subject: m.subject,
      thread_id: null,
      to_handle: resolvePartyHandle(m.to),
      type: m.type,
    }
  })

  responses['orchestration inbox --limit 100 --full --json'] = envelope(ids, runtimeId, {
    count: messages.length,
    messages,
  })

  // 8. orchestration worker-list --limit 100 --json
  responses['orchestration worker-list --limit 100 --json'] = {
    ok: true,
    result: {
      scope: { run: runId, source: 'bound' },
      workers: spec.workers.map((w, idx) => {
        const entry: Record<string, unknown> = {
          agent: w.agent,
          dispatchId: ids.token('ctx'),
          host: 'host-1',
          liveness: w.liveness,
          state: w.state,
          taskId: `task_${String(spec.index * 100 + idx + 1).padStart(5, '0')}`,
          terminal: `structworker:${w.terminal}`,
          terminalState: w.liveness === 'live' ? 'active' : 'released',
          workspace: w.workspace,
        }
        if (w.outcome) entry.outcome = w.outcome
        return entry
      }),
    },
  }

  return { baseTime, responses }
}

// --- Six scenario specifications -----------------------------------------------------------

function flatSpec(): ScenarioSpec {
  // 평면형: 봇 5개가 각자 독립적으로 작업하며 봇 간 위임·보고 메일이 없음.
  return {
    index: 1,
    bots: [
      { name: 'bot-a', agent: 'claude', specialty: '문서 점검', lastSaid: '문서 링크 확인을 마쳤습니다.' },
      { name: 'bot-b', agent: 'codex', specialty: '단위 테스트 정리', lastSaid: '테스트 12건을 실행했습니다.' },
      { name: 'bot-c', agent: 'antigravity', specialty: '정적 검사', lastSaid: '경고 0건을 확인했습니다.' },
      { name: 'bot-d', agent: 'claude', specialty: '로그 요약', lastSaid: '최근 1시간 로그가 정상입니다.' },
      { name: 'bot-e', agent: 'codex', specialty: '릴리스 초안', paused: true, lastSaid: '일시 정지 상태입니다.' },
    ],
    items: [
      {
        bot: 'bot-a',
        status: 'needs_you',
        title: '문서 안내 문구 선택',
        ageMin: 12,
        ask: {
          context: '안내 문서 첫 문단의 톤을 정해야 합니다.',
          gist: '문구 톤 선택',
          decisions: [
            {
              question: '안내 문단 스타일을 골라 주세요.',
              options: [
                { label: '짧은 요약형', detail: '핵심 세 줄만 표시', recommended: true },
                { label: '단계별 설명형', detail: '순서대로 안내' },
              ],
            },
          ],
        },
      },
      { bot: 'bot-b', status: 'in_progress', title: '회귀 테스트 보강', ageMin: 15, workingDispatch: true },
      { bot: 'bot-c', status: 'planned', title: '규칙 목록 검토', ageMin: 40 },
      { bot: 'bot-d', status: 'done', title: '일일 상태 요약', ageMin: 80 },
    ],
    mails: [
      {
        from: 'structworker:worker-1',
        to: 'run_0001',
        type: 'worker_done',
        subject: '독립 작업 완료',
        body: '할당된 정적 점검을 완료했습니다.',
        ageMin: 18,
      },
    ],
    agents: [
      { bot: 'bot-b', state: 'working', taskTitle: '회귀 테스트 보강', ageMin: 14 },
      { bot: 'bot-a', state: 'done', taskTitle: '문서 점검', ageMin: 30 },
    ],
    automations: [
      { name: 'auto-1', bot: 'bot-c', enabled: true, lastRunStatus: 'completed', lastRunAgeMin: 45, nextRunInMin: 75 },
    ],
    workers: [
      { workspace: 'ws-1', agent: 'codex', state: 'succeeded', liveness: 'exited', terminal: 'worker-1' },
    ],
  }
}

function hubSpec(): ScenarioSpec {
  // 허브형: hub 1개가 나머지 봇 5개에 일을 분배하고 보고를 받음.
  // 결정 대기 6가지 경우와 정체·이상 신호 6가지를 모두 포함.
  return {
    index: 2,
    bots: [
      { name: 'hub', agent: 'claude', specialty: '전체 작업 조율', extraChats: 1, lastSaid: '하위 봇 5개에 점검을 분배했습니다.' },
      { name: 'bot-a', agent: 'codex', specialty: '패키지 점검', lastSaid: '완료 기준 확인을 기다리고 있습니다.' },
      { name: 'bot-b', agent: 'claude', specialty: '환경 검증', lastSaid: '대상 환경과 알림 수준 선택을 기다립니다.' },
      { name: 'bot-c', agent: 'antigravity', specialty: '통합 확인', lastSaid: '확인 항목과 요약 형식을 기다립니다.' },
      { name: 'bot-d', agent: 'codex', specialty: '장기 작업 추적', lastSaid: '이전 작업 기록을 정리했습니다.' },
      { name: 'bot-e', agent: 'claude', specialty: '외부 결과 대기', lastSaid: '외부 회신을 기다리고 있습니다.' },
    ],
    items: [
      // Case 1: 질문 1개 + 선택지 있음 + 추천 있음 + stale-needs-you (45분 경과)
      {
        bot: 'hub',
        status: 'needs_you',
        title: '배포 창 일정 확정',
        ageMin: 45,
        ask: {
          context: '모든 사전 점검이 끝났습니다. 배포 시간대를 결정해 주세요.',
          gist: '배포 시간대 선택',
          decisions: [
            {
              question: '배포 창을 언제로 잡을까요?',
              options: [
                { label: '오늘 저녁', detail: '트래픽이 가장 적은 시간대', recommended: true },
                { label: '내일 오전', detail: '근무 시작 직후 모니터링 가능' },
                { label: '다음 주', detail: '추가 점검 뒤 진행' },
              ],
            },
          ],
        },
      },
      // Case 2: 질문 1개 + 선택지 없음
      {
        bot: 'bot-a',
        status: 'needs_you',
        title: '검증 완료 기준 입력',
        ageMin: 15,
        ask: {
          context: '자동 검증에 넣을 완료 기준 문장이 비어 있습니다.',
          gist: '자유 입력 필요',
          decisions: [
            {
              question: '이 항목의 완료 기준을 한 줄로 적어 주세요.',
              options: [],
            },
          ],
        },
      },
      // Case 3: 질문 여러 개 + 선택지 있음(추천 없음) + 여러 개 고르기
      {
        bot: 'bot-b',
        status: 'needs_you',
        title: '점검 대상 및 알림 설정',
        ageMin: 10,
        ask: {
          context: '이번 점검에 포함할 환경과 실패 알림 수준을 정해야 합니다.',
          gist: '환경 복수 선택 및 알림 수준',
          decisions: [
            {
              question: '점검 대상 환경을 모두 골라 주세요.',
              multi: true,
              options: [
                { label: '스테이징', detail: '통합 검증 환경' },
                { label: '카나리', detail: '일부 트래픽 환경' },
                { label: '샌드박스', detail: '격리 테스트 환경' },
              ],
            },
            {
              question: '실패 시 알림 수준을 골라 주세요.',
              options: [
                { label: '요약만 표시' },
                { label: '즉시 경고' },
              ],
            },
          ],
        },
      },
      // Case 4: 질문 여러 개 + 추천 있음 + 여러 개 고르기
      {
        bot: 'bot-c',
        status: 'needs_you',
        title: '통합 확인 범위 선택',
        ageMin: 5,
        ask: {
          context: '통합 확인 체크리스트 중 이번 회차에 포함할 항목을 고르세요.',
          gist: '체크리스트 복수 선택',
          decisions: [
            {
              question: '함께 확인할 항목을 골라 주세요.',
              multi: true,
              options: [
                { label: '응답 형식 점검', detail: 'JSON 스키마 확인', recommended: true },
                { label: '지연 시간 측정', detail: '평균 응답 시간 확인' },
                { label: '오류 복구 확인', detail: '재시도 동작 검증' },
              ],
            },
            {
              question: '결과 요약 형식을 골라 주세요.',
              options: [
                { label: '표 형식', recommended: true },
                { label: '목록 형식' },
              ],
            },
          ],
        },
      },
      // Signal: orphan-in-progress (작업자·에이전트 없이 90분 경과)
      {
        bot: 'bot-d',
        status: 'in_progress',
        title: '오래된 진행 중 작업',
        ageMin: 90,
        workingDispatch: false,
      },
      // Signal: long-waiting (30시간 경과)
      {
        bot: 'bot-e',
        status: 'waiting',
        title: '외부 승인 회신 대기',
        ageMin: 30 * 60,
        waitNote: '하위 점검 결과를 기다리는 중입니다.',
      },
      { bot: 'hub', status: 'in_progress', title: '주간 점검 총괄', ageMin: 8, workingDispatch: true },
      { bot: 'bot-a', status: 'done', title: '기초 점검 완료', ageMin: 120 },
    ],
    mails: [
      { from: 'hub', to: 'bot-a', type: 'handoff', subject: '패키지 점검 위임', body: '기본 점검을 진행해 주세요.', ageMin: 40 },
      { from: 'hub', to: 'bot-b', type: 'handoff', subject: '환경 검증 위임', body: '대상 환경 설정을 확인해 주세요.', ageMin: 38 },
      { from: 'hub', to: 'bot-c', type: 'handoff', subject: '통합 확인 위임', body: '통합 체크리스트를 실행해 주세요.', ageMin: 35 },
      { from: 'hub', to: 'bot-d', type: 'handoff', subject: '장기 작업 추적 위임', body: '진행 중 항목 상태를 점검해 주세요.', ageMin: 32 },
      { from: 'hub', to: 'bot-e', type: 'handoff', subject: '외부 결과 추적 위임', body: '회신 도착 여부를 확인해 주세요.', ageMin: 30 },
      { from: 'bot-a', to: 'hub', type: 'status', subject: '패키지 점검 진행 보고', body: '완료 기준 질문을 올렸습니다.', ageMin: 14 },
      { from: 'bot-b', to: 'hub', type: 'status', subject: '환경 검증 진행 보고', body: '환경 선택 대기를 올렸습니다.', ageMin: 9 },
      { from: 'bot-c', to: 'hub', type: 'status', subject: '통합 확인 진행 보고', body: '체크리스트 질문을 올렸습니다.', ageMin: 4 },
      { from: 'structworker:worker-1', to: 'run_0002', type: 'worker_done', subject: '보조 작업 완료', body: '로그 수집을 끝냈습니다.', ageMin: 6 },
    ],
    agents: [
      { bot: 'hub', state: 'working', taskTitle: '주간 점검 총괄', ageMin: 8 },
      { bot: 'bot-b', state: 'blocked', taskTitle: '환경 검증 권한 대기', ageMin: 22 },
      { bot: 'bot-c', state: 'working', taskTitle: '통합 확인 준비', ageMin: 11 },
    ],
    automations: [
      { name: 'auto-1', bot: 'hub', enabled: true, lastRunStatus: 'completed', lastRunAgeMin: 30, nextRunInMin: 90 },
      { name: 'auto-2', bot: 'bot-a', enabled: true, lastRunStatus: 'failed', lastRunAgeMin: 25, nextRunInMin: 95 },
      { name: 'auto-3', bot: 'bot-e', enabled: false, lastRunStatus: 'skipped', lastRunAgeMin: 180, nextRunInMin: null },
    ],
    workers: [
      { workspace: 'ws-1', agent: 'claude', state: 'ready', liveness: 'live', outcome: 'in_progress', terminal: 'worker-1' },
      { workspace: 'ws-2', agent: 'codex', state: 'failed', liveness: 'exited', outcome: 'failed', terminal: 'worker-2' },
      { workspace: 'ws-3', agent: 'antigravity', state: 'succeeded', liveness: 'exited', terminal: 'worker-3' },
    ],
  }
}

function layeredSpec(): ScenarioSpec {
  // 다단 계층형: hub -> lead-1, lead-2 -> worker-1..4 (깊이 2 트리 + 층간 질의).
  return {
    index: 3,
    bots: [
      { name: 'hub', agent: 'claude', specialty: '최상위 계획' },
      { name: 'lead-1', agent: 'claude', specialty: '앞단 리드' },
      { name: 'lead-2', agent: 'codex', specialty: '뒷단 리드' },
      { name: 'worker-1', agent: 'codex', specialty: '모듈 구현 A' },
      { name: 'worker-2', agent: 'antigravity', specialty: '모듈 구현 B' },
      { name: 'worker-3', agent: 'codex', specialty: '데이터 검증 A' },
      { name: 'worker-4', agent: 'claude', specialty: '데이터 검증 B' },
    ],
    items: [
      {
        bot: 'lead-1',
        status: 'needs_you',
        title: '인터페이스 변경 승인',
        ageMin: 20,
        ask: {
          context: 'worker-1과 worker-2 사이 공용 필드 추가 여부를 결정해야 합니다.',
          gist: '공용 필드 추가 승인',
          decisions: [
            {
              question: '선택 필드를 추가할까요?',
              options: [
                { label: '추가 후 하위 호환 유지', recommended: true },
                { label: '기존 형식 유지' },
              ],
            },
          ],
        },
      },
      { bot: 'worker-1', status: 'in_progress', title: '모듈 A 작업', ageMin: 10, workingDispatch: true },
      { bot: 'worker-3', status: 'waiting', title: '스키마 확정 대기', ageMin: 90, waitNote: 'lead-2의 스키마 확인을 기다립니다.' },
      { bot: 'worker-4', status: 'planned', title: '검증 보고서 작성', ageMin: 50 },
    ],
    mails: [
      { from: 'hub', to: 'lead-1', type: 'handoff', subject: '앞단 묶음 위임', body: 'worker-1, worker-2에 작업을 배분해 주세요.', ageMin: 60 },
      { from: 'hub', to: 'lead-2', type: 'handoff', subject: '뒷단 묶음 위임', body: 'worker-3, worker-4에 검증을 맡겨 주세요.', ageMin: 58 },
      { from: 'lead-1', to: 'worker-1', type: 'handoff', subject: '모듈 A 구현 위임', body: '모듈 A 구현을 시작해 주세요.', ageMin: 45 },
      { from: 'lead-1', to: 'worker-2', type: 'handoff', subject: '모듈 B 구현 위임', body: '모듈 B 구현을 시작해 주세요.', ageMin: 44 },
      { from: 'lead-2', to: 'worker-3', type: 'handoff', subject: '데이터 검증 A 위임', body: '입력 검증을 돌려 주세요.', ageMin: 40 },
      { from: 'lead-2', to: 'worker-4', type: 'handoff', subject: '데이터 검증 B 위임', body: '출력 일관성을 확인해 주세요.', ageMin: 39 },
      { from: 'worker-1', to: 'lead-1', type: 'status', subject: '모듈 A 중간 보고', body: '초안 구현을 마쳤습니다.', ageMin: 22 },
      { from: 'worker-3', to: 'hub', type: 'question', subject: '기준 시각 확인 질의', body: '층을 건너 기준 시각 규약을 확인합니다.', ageMin: 15 },
    ],
    agents: [
      { bot: 'worker-1', state: 'working', taskTitle: '모듈 A 구현', ageMin: 10 },
      { bot: 'lead-2', state: 'working', taskTitle: '검증 결과 취합', ageMin: 16 },
    ],
    automations: [
      { name: 'auto-1', bot: 'hub', enabled: true, lastRunStatus: 'completed', lastRunAgeMin: 60, nextRunInMin: 60 },
    ],
    workers: [
      { workspace: 'ws-1', agent: 'codex', state: 'ready', liveness: 'live', outcome: 'in_progress', terminal: 'worker-1' },
    ],
  }
}

function meshSpec(): ScenarioSpec {
  // 메시형: 여러 봇이 서로 동등하게 위임 메일을 주고받아 상호 쌍(mutual)이 주 계층보다 많음.
  return {
    index: 4,
    bots: [
      { name: 'bot-a', agent: 'claude', specialty: '설계 검토' },
      { name: 'bot-b', agent: 'codex', specialty: '구현 검토' },
      { name: 'bot-c', agent: 'antigravity', specialty: '테스트 검토' },
      { name: 'bot-d', agent: 'claude', specialty: '성능 검토' },
      { name: 'bot-e', agent: 'codex', specialty: '보안 검토' },
    ],
    items: [
      {
        bot: 'bot-a',
        status: 'needs_you',
        title: '교차 검토 우선순위 선택',
        ageMin: 18,
        ask: {
          context: '서로 검토할 항목이 여러 개 쌓였습니다.',
          gist: '우선 검토 항목 선택',
          decisions: [
            {
              question: '먼저 진행할 교차 검토를 골라 주세요.',
              multi: true,
              options: [
                { label: '성능 회귀 확인' },
                { label: '보안 규칙 확인' },
              ],
            },
          ],
        },
      },
      { bot: 'bot-b', status: 'in_progress', title: '상호 검토 반영', ageMin: 12, workingDispatch: true },
      { bot: 'bot-c', status: 'done', title: '테스트 목록 공유', ageMin: 55 },
    ],
    mails: [
      // Mutual pairs: a<->b, b<->c, c<->d, d<->a, b<->e (each 1 handoff both ways => 3 vs 3)
      { from: 'bot-a', to: 'bot-b', type: 'handoff', subject: '설계안 검토 요청', body: '변경된 인터페이스를 봐 주세요.', ageMin: 50 },
      { from: 'bot-b', to: 'bot-a', type: 'handoff', subject: '구현 변경 검토 요청', body: '설계와 맞는지 확인해 주세요.', ageMin: 46 },
      { from: 'bot-b', to: 'bot-c', type: 'handoff', subject: '테스트 케이스 요청', body: '경계 조건 테스트를 부탁합니다.', ageMin: 42 },
      { from: 'bot-c', to: 'bot-b', type: 'handoff', subject: '실패 재현 확인 요청', body: '실패한 케이스 원인을 봐 주세요.', ageMin: 38 },
      { from: 'bot-c', to: 'bot-d', type: 'handoff', subject: '측정 시나리오 요청', body: '반복 실행 시간을 재 주세요.', ageMin: 34 },
      { from: 'bot-d', to: 'bot-c', type: 'handoff', subject: '벤치마크 검증 요청', body: '기준선 변동이 없는지 확인해 주세요.', ageMin: 30 },
      { from: 'bot-d', to: 'bot-a', type: 'handoff', subject: '부하 한도 조율', body: '상한 값을 함께 맞춰 주세요.', ageMin: 26 },
      { from: 'bot-a', to: 'bot-d', type: 'handoff', subject: '예산 기준 검토 요청', body: '시간 예산 표를 확인해 주세요.', ageMin: 22 },
      { from: 'bot-b', to: 'bot-e', type: 'handoff', subject: '입력 검증 검토 요청', body: '외부 입력 경계를 확인해 주세요.', ageMin: 16 },
      { from: 'bot-e', to: 'bot-b', type: 'handoff', subject: '허용목록 수정 요청', body: '누락된 규칙을 보완해 주세요.', ageMin: 12 },
    ],
    agents: [
      { bot: 'bot-b', state: 'working', taskTitle: '상호 검토 반영', ageMin: 12 },
      { bot: 'bot-e', state: 'working', taskTitle: '보안 규칙 확인', ageMin: 9 },
    ],
    automations: [
      { name: 'auto-1', bot: 'bot-c', enabled: true, lastRunStatus: 'completed', lastRunAgeMin: 50, nextRunInMin: 70 },
    ],
    workers: [
      { workspace: 'ws-1', agent: 'codex', state: 'ready', liveness: 'live', outcome: 'in_progress', terminal: 'worker-1' },
    ],
  }
}

function isolatedSpec(): ScenarioSpec {
  // 고립 섞임: 연결된 무리(hub -> bot-a, bot-b 와 bot-c <-> bot-d) + 고립 봇 3개(bot-e, bot-f, bot-g).
  return {
    index: 5,
    bots: [
      { name: 'hub', agent: 'claude', specialty: '무리 대표' },
      { name: 'bot-a', agent: 'codex', specialty: '연결 작업 A' },
      { name: 'bot-b', agent: 'antigravity', specialty: '연결 작업 B' },
      { name: 'bot-c', agent: 'claude', specialty: '상호 작업 C' },
      { name: 'bot-d', agent: 'codex', specialty: '상호 작업 D' },
      { name: 'bot-e', agent: 'claude', specialty: '독립 작업 E' },
      { name: 'bot-f', agent: 'codex', specialty: '독립 작업 F' },
      { name: 'bot-g', agent: 'antigravity', specialty: '독립 작업 G', paused: true },
    ],
    items: [
      {
        bot: 'bot-e',
        status: 'needs_you',
        title: '고립 봇 작업 계속 여부',
        ageMin: 35,
        ask: {
          context: '연결된 다른 봇이 없는 독립 작업입니다.',
          gist: '계속 진행 여부 확인',
          decisions: [
            {
              question: '이 독립 작업을 계속 진행할까요?',
              options: [],
            },
          ],
        },
      },
      { bot: 'bot-a', status: 'in_progress', title: '연결 무리 작업 A', ageMin: 10, workingDispatch: true },
      { bot: 'bot-f', status: 'planned', title: '독립 점검 대기', ageMin: 40 },
    ],
    mails: [
      { from: 'hub', to: 'bot-a', type: 'handoff', subject: '무리 작업 A 위임', body: 'A 구역을 점검해 주세요.', ageMin: 30 },
      { from: 'hub', to: 'bot-b', type: 'handoff', subject: '무리 작업 B 위임', body: 'B 구역을 점검해 주세요.', ageMin: 28 },
      { from: 'bot-a', to: 'hub', type: 'status', subject: '무리 작업 A 보고', body: '진행 중입니다.', ageMin: 12 },
      { from: 'bot-c', to: 'bot-d', type: 'handoff', subject: '상호 점검 C->D', body: '결과를 교차 확인해 주세요.', ageMin: 20 },
      { from: 'bot-d', to: 'bot-c', type: 'handoff', subject: '상호 점검 D->C', body: '수정안을 확인해 주세요.', ageMin: 15 },
    ],
    agents: [
      { bot: 'bot-a', state: 'working', taskTitle: '연결 무리 작업 A', ageMin: 10 },
    ],
    automations: [
      { name: 'auto-1', bot: 'bot-f', enabled: true, lastRunStatus: 'completed', lastRunAgeMin: 70, nextRunInMin: 50 },
    ],
    workers: [
      { workspace: 'ws-1', agent: 'codex', state: 'succeeded', liveness: 'exited', terminal: 'worker-1' },
    ],
  }
}

function largeSpec(): ScenarioSpec {
  // 큰 데이터: 봇 50개 (hub 1 + lead-1..5 + worker-1..20 + bot-a..x 24).
  const providers: Provider[] = ['claude', 'codex', 'antigravity']
  const bots: BotDef[] = [
    { name: 'hub', agent: 'claude', specialty: '대규모 보드 중앙 조율', extraChats: 1 },
  ]
  for (let i = 1; i <= 5; i++) {
    bots.push({ name: `lead-${i}`, agent: providers[i % 3], specialty: `그룹 ${i} 리드` })
  }
  for (let i = 1; i <= 20; i++) {
    bots.push({ name: `worker-${i}`, agent: providers[i % 3], specialty: `실행 워커 ${i}` })
  }
  for (let i = 0; i < 24; i++) {
    const letter = String.fromCharCode('a'.charCodeAt(0) + i)
    bots.push({
      name: `bot-${letter}`,
      agent: providers[i % 3],
      specialty: `보조 봇 ${i + 1}`,
      paused: i >= 21,
    })
  }

  const items: ItemSpec[] = [
    {
      bot: 'hub',
      status: 'needs_you',
      title: '대규모 배치 실행 승인',
      ageMin: 40,
      ask: {
        context: '봇 50개 구성을 일괄 점검할 준비가 끝났습니다.',
        gist: '배치 점검 승인',
        decisions: [
          {
            question: '점검을 시작할 그룹을 골라 주세요.',
            multi: true,
            options: [
              { label: '그룹 1~3', recommended: true },
              { label: '그룹 4~5' },
              { label: '독립 봇 묶음' },
            ],
          },
        ],
      },
    },
    {
      bot: 'lead-1',
      status: 'needs_you',
      title: '리드 1 우선순위 확인',
      ageMin: 22,
      ask: {
        context: '하위 워커 4개의 작업 순서를 조정해야 합니다.',
        gist: '작업 순서 확인',
        decisions: [
          {
            question: '먼저 처리할 작업을 골라 주세요.',
            options: [
              { label: '정적 점검 우선', recommended: true },
              { label: '통합 검증 우선' },
            ],
          },
        ],
      },
    },
    {
      bot: 'lead-2',
      status: 'needs_you',
      title: '리드 2 메모 입력 요청',
      ageMin: 12,
      ask: {
        context: '배포 노트에 넣을 한 줄 요약이 필요합니다.',
        gist: '요약 문장 입력',
        decisions: [{ question: '배포 노트에 적을 한 줄 요약을 입력해 주세요.', options: [] }],
      },
    },
    { bot: 'worker-1', status: 'in_progress', title: '워커 1 점검', ageMin: 8, workingDispatch: true },
    { bot: 'worker-5', status: 'in_progress', title: '워커 5 점검', ageMin: 14, workingDispatch: true },
    { bot: 'worker-9', status: 'in_progress', title: '워커 9 정체 항목', ageMin: 85, workingDispatch: false },
    { bot: 'bot-a', status: 'waiting', title: '보조 봇 대기 항목', ageMin: 26 * 60, waitNote: '상위 리드 결정을 기다립니다.' },
  ]

  // Give remaining bots a lightweight item each (planned / done) for realistic density
  for (let i = 1; i <= 15; i++) {
    items.push({
      bot: `worker-${i}`,
      status: i % 3 === 0 ? 'done' : 'planned',
      title: `워커 ${i} 정기 항목`,
      ageMin: 30 + i * 5,
    })
  }
  for (let i = 0; i < 12; i++) {
    const letter = String.fromCharCode('a'.charCodeAt(0) + i)
    items.push({
      bot: `bot-${letter}`,
      status: i % 2 === 0 ? 'planned' : 'done',
      title: `보조 작업 ${i + 1}`,
      ageMin: 20 + i * 6,
    })
  }

  const mails: MailSpec[] = []
  let age = 90
  // hub -> lead-1..5
  for (let i = 1; i <= 5; i++) {
    mails.push({
      from: 'hub',
      to: `lead-${i}`,
      type: 'handoff',
      subject: `그룹 ${i} 작업 위임`,
      body: `그룹 ${i} 하위 워커들을 조율해 주세요.`,
      ageMin: age--,
    })
  }
  // lead-1..5 -> worker-1..20 (4 workers each)
  for (let i = 1; i <= 20; i++) {
    const leadIdx = Math.floor((i - 1) / 4) + 1
    mails.push({
      from: `lead-${leadIdx}`,
      to: `worker-${i}`,
      type: 'handoff',
      subject: `워커 ${i} 작업 위임`,
      body: `지정된 모듈 ${i} 점검을 진행해 주세요.`,
      ageMin: age--,
    })
  }
  // Mutual exchanges among bot-a..bot-h (4 pairs)
  const mutuals: [string, string][] = [
    ['bot-a', 'bot-b'],
    ['bot-c', 'bot-d'],
    ['bot-e', 'bot-f'],
    ['bot-g', 'bot-h'],
  ]
  for (const [x, y] of mutuals) {
    mails.push({ from: x, to: y, type: 'handoff', subject: '상호 검토 요청', body: '변경 사항을 확인해 주세요.', ageMin: age-- })
    mails.push({ from: y, to: x, type: 'handoff', subject: '상호 검토 회신', body: '반대쪽 변경도 확인해 주세요.', ageMin: age-- })
  }
  // Status reports back to hub
  for (let i = 1; i <= 5; i++) {
    mails.push({
      from: `lead-${i}`,
      to: 'hub',
      type: 'status',
      subject: `그룹 ${i} 상태 보고`,
      body: `그룹 ${i} 진행 상황을 보고합니다.`,
      ageMin: Math.max(2, age--),
    })
  }

  return {
    index: 6,
    bots,
    items,
    mails,
    agents: [
      { bot: 'hub', state: 'working', taskTitle: '대규모 보드 조율', ageMin: 6 },
      { bot: 'lead-1', state: 'working', taskTitle: '그룹 1 취합', ageMin: 11 },
      { bot: 'lead-2', state: 'blocked', taskTitle: '권한 확인 대기', ageMin: 19 },
      { bot: 'worker-1', state: 'working', taskTitle: '워커 1 점검', ageMin: 8 },
      { bot: 'worker-5', state: 'working', taskTitle: '워커 5 점검', ageMin: 14 },
    ],
    automations: [
      { name: 'auto-1', bot: 'hub', enabled: true, lastRunStatus: 'completed', lastRunAgeMin: 20, nextRunInMin: 100 },
      { name: 'auto-2', bot: 'lead-1', enabled: true, lastRunStatus: 'failed', lastRunAgeMin: 35, nextRunInMin: 85 },
      { name: 'auto-3', bot: 'lead-3', enabled: true, lastRunStatus: 'completed', lastRunAgeMin: 55, nextRunInMin: 65 },
      { name: 'auto-4', bot: 'bot-a', enabled: false, lastRunStatus: 'skipped', lastRunAgeMin: 140, nextRunInMin: null },
    ],
    workers: [
      { workspace: 'ws-1', agent: 'claude', state: 'ready', liveness: 'live', outcome: 'in_progress', terminal: 'worker-1' },
      { workspace: 'ws-2', agent: 'codex', state: 'ready', liveness: 'live', outcome: 'in_progress', terminal: 'worker-2' },
      { workspace: 'ws-3', agent: 'antigravity', state: 'failed', liveness: 'exited', outcome: 'failed', terminal: 'worker-3' },
      { workspace: 'ws-4', agent: 'codex', state: 'succeeded', liveness: 'exited', terminal: 'worker-4' },
    ],
    worktreeLimit: 12,
  }
}

const SCENARIO_BUILDERS: Record<ScenarioName, () => ScenarioSpec> = {
  flat: flatSpec,
  hub: hubSpec,
  layered: layeredSpec,
  mesh: meshSpec,
  isolated: isolatedSpec,
  large: largeSpec,
}

/** Pure generator: reference epoch ms -> map of filename (`flat.json`, ...) to formatted JSON text. */
export function generateFixtures(baseTime: number = DEFAULT_BASE_TIME): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of SCENARIOS) {
    const fixture = buildScenario(SCENARIO_BUILDERS[name](), baseTime)
    out[`${name}.json`] = JSON.stringify(fixture, null, 2) + '\n'
  }
  return out
}

/** Writes all generated fixture files to `outDir` and returns the list of written filenames. */
export function writeFixtures(outDir: string, baseTime: number = DEFAULT_BASE_TIME): string[] {
  mkdirSync(outDir, { recursive: true })
  const files = generateFixtures(baseTime)
  const written: string[] = []
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(outDir, name), content, 'utf8')
    written.push(name)
  }
  return written
}

// CLI entrypoint: `node demo/make-fixtures.ts [outDir]` (defaults to `demo/fixtures`).
const thisFile = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === resolve(thisFile)) {
  const arg = process.argv[2] === '--out' ? process.argv[3] : process.argv[2]
  const outDir = arg ? resolve(arg) : fileURLToPath(new URL('./fixtures', import.meta.url))
  const written = writeFixtures(outDir, DEFAULT_BASE_TIME)
  process.stdout.write(`wrote ${written.length} fixture files: ${written.join(', ')}\n`)
}
