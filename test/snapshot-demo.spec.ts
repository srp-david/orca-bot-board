// AC-1: the six demo scenarios become the expected Snapshot. The numbers below are counted by hand
// from the scenario specs in demo/make-fixtures.ts, not from the builder.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { DEMO_BOT_NAME, checkAnonymity } from './guards.ts'
import { SCENARIOS, expectedPath, loadRaw, type Scenario } from './snapshot-fixtures.ts'

type NeedsYou = {
  bot: string
  title: string
  text: string
  decisions: { question: string; labels: string[]; recommended: string[]; multi: boolean }[]
}

type Expected = {
  bots: number
  open: number
  byStatus: { needs_you: number; in_progress: number; waiting: number; planned: number }
  needsYou: NeedsYou[] // oldest first
  flows: { total: number; fromBot: number; toBot: number }
  agents: { agent: number; worker: number }
  score: Snapshot['score']
  signals: Snapshot['signals'][number]['kind'][]
  homeBots: number
}

const ONE_OF_EACH: Expected['signals'] = [
  'stale-needs-you', 'orphan-in-progress', 'failed-automation', 'failed-worker', 'blocked-agent', 'long-waiting',
]

const EXPECTED: Record<Scenario, Expected> = {
  flat: {
    bots: 5,
    open: 3,
    byStatus: { needs_you: 1, in_progress: 1, waiting: 0, planned: 1 },
    needsYou: [
      {
        bot: 'bot-a',
        title: '문서 안내 문구 선택',
        text: '안내 문서 첫 문단의 톤을 정해야 합니다.\n안내 문단 스타일을 골라 주세요.',
        decisions: [
          { question: '안내 문단 스타일을 골라 주세요.', labels: ['짧은 요약형', '단계별 설명형'], recommended: ['짧은 요약형'], multi: false },
        ],
      },
    ],
    flows: { total: 1, fromBot: 0, toBot: 0 },
    agents: { agent: 2, worker: 2 },
    score: { working: 1, byProvider: { codex: 1 }, needsYou: 1, blocked: 0, failed: 0 },
    signals: [],
    homeBots: 5,
  },
  hub: {
    bots: 6,
    open: 7,
    byStatus: { needs_you: 4, in_progress: 2, waiting: 1, planned: 0 },
    needsYou: [
      {
        bot: 'hub',
        title: '배포 창 일정 확정',
        text: '모든 사전 점검이 끝났습니다. 배포 시간대를 결정해 주세요.\n배포 창을 언제로 잡을까요?',
        decisions: [
          { question: '배포 창을 언제로 잡을까요?', labels: ['오늘 저녁', '내일 오전', '다음 주'], recommended: ['오늘 저녁'], multi: false },
        ],
      },
      {
        bot: 'bot-a',
        title: '검증 완료 기준 입력',
        text: '자동 검증에 넣을 완료 기준 문장이 비어 있습니다.\n이 항목의 완료 기준을 한 줄로 적어 주세요.',
        decisions: [{ question: '이 항목의 완료 기준을 한 줄로 적어 주세요.', labels: [], recommended: [], multi: false }],
      },
      {
        bot: 'bot-b',
        title: '점검 대상 및 알림 설정',
        text: '이번 점검에 포함할 환경과 실패 알림 수준을 정해야 합니다.\n점검 대상 환경을 모두 골라 주세요.\n실패 시 알림 수준을 골라 주세요.',
        decisions: [
          { question: '점검 대상 환경을 모두 골라 주세요.', labels: ['스테이징', '카나리', '샌드박스'], recommended: [], multi: true },
          { question: '실패 시 알림 수준을 골라 주세요.', labels: ['요약만 표시', '즉시 경고'], recommended: [], multi: false },
        ],
      },
      {
        bot: 'bot-c',
        title: '통합 확인 범위 선택',
        text: '통합 확인 체크리스트 중 이번 회차에 포함할 항목을 고르세요.\n함께 확인할 항목을 골라 주세요.\n결과 요약 형식을 골라 주세요.',
        decisions: [
          { question: '함께 확인할 항목을 골라 주세요.', labels: ['응답 형식 점검', '지연 시간 측정', '오류 복구 확인'], recommended: ['응답 형식 점검'], multi: true },
          { question: '결과 요약 형식을 골라 주세요.', labels: ['표 형식', '목록 형식'], recommended: ['표 형식'], multi: false },
        ],
      },
    ],
    flows: { total: 9, fromBot: 8, toBot: 8 },
    agents: { agent: 3, worker: 4 },
    score: { working: 2, byProvider: { claude: 1, antigravity: 1 }, needsYou: 4, blocked: 1, failed: 2 },
    signals: ONE_OF_EACH,
    homeBots: 6,
  },
  layered: {
    bots: 7,
    open: 4,
    byStatus: { needs_you: 1, in_progress: 1, waiting: 1, planned: 1 },
    needsYou: [
      {
        bot: 'lead-1',
        title: '인터페이스 변경 승인',
        text: 'worker-1과 worker-2 사이 공용 필드 추가 여부를 결정해야 합니다.\n선택 필드를 추가할까요?',
        decisions: [
          { question: '선택 필드를 추가할까요?', labels: ['추가 후 하위 호환 유지', '기존 형식 유지'], recommended: ['추가 후 하위 호환 유지'], multi: false },
        ],
      },
    ],
    flows: { total: 8, fromBot: 8, toBot: 8 },
    agents: { agent: 2, worker: 2 },
    score: { working: 2, byProvider: { codex: 2 }, needsYou: 1, blocked: 0, failed: 0 },
    signals: [],
    homeBots: 7,
  },
  mesh: {
    bots: 5,
    open: 2,
    byStatus: { needs_you: 1, in_progress: 1, waiting: 0, planned: 0 },
    needsYou: [
      {
        bot: 'bot-a',
        title: '교차 검토 우선순위 선택',
        text: '서로 검토할 항목이 여러 개 쌓였습니다.\n먼저 진행할 교차 검토를 골라 주세요.',
        decisions: [
          { question: '먼저 진행할 교차 검토를 골라 주세요.', labels: ['성능 회귀 확인', '보안 규칙 확인'], recommended: [], multi: true },
        ],
      },
    ],
    flows: { total: 10, fromBot: 10, toBot: 10 },
    agents: { agent: 2, worker: 2 },
    score: { working: 2, byProvider: { codex: 2 }, needsYou: 1, blocked: 0, failed: 0 },
    signals: [],
    homeBots: 5,
  },
  isolated: {
    bots: 8,
    open: 3,
    byStatus: { needs_you: 1, in_progress: 1, waiting: 0, planned: 1 },
    needsYou: [
      {
        bot: 'bot-e',
        title: '고립 봇 작업 계속 여부',
        text: '연결된 다른 봇이 없는 독립 작업입니다.\n이 독립 작업을 계속 진행할까요?',
        decisions: [{ question: '이 독립 작업을 계속 진행할까요?', labels: [], recommended: [], multi: false }],
      },
    ],
    flows: { total: 5, fromBot: 5, toBot: 5 },
    agents: { agent: 1, worker: 2 },
    score: { working: 1, byProvider: { codex: 1 }, needsYou: 1, blocked: 0, failed: 0 },
    signals: ['stale-needs-you'],
    homeBots: 8,
  },
  large: {
    bots: 50,
    open: 23,
    byStatus: { needs_you: 3, in_progress: 3, waiting: 1, planned: 16 },
    needsYou: [
      {
        bot: 'hub',
        title: '대규모 배치 실행 승인',
        text: '봇 50개 구성을 일괄 점검할 준비가 끝났습니다.\n점검을 시작할 그룹을 골라 주세요.',
        decisions: [
          { question: '점검을 시작할 그룹을 골라 주세요.', labels: ['그룹 1~3', '그룹 4~5', '독립 봇 묶음'], recommended: ['그룹 1~3'], multi: true },
        ],
      },
      {
        bot: 'lead-1',
        title: '리드 1 우선순위 확인',
        text: '하위 워커 4개의 작업 순서를 조정해야 합니다.\n먼저 처리할 작업을 골라 주세요.',
        decisions: [
          { question: '먼저 처리할 작업을 골라 주세요.', labels: ['정적 점검 우선', '통합 검증 우선'], recommended: ['정적 점검 우선'], multi: false },
        ],
      },
      {
        bot: 'lead-2',
        title: '리드 2 메모 입력 요청',
        text: '배포 노트에 넣을 한 줄 요약이 필요합니다.\n배포 노트에 적을 한 줄 요약을 입력해 주세요.',
        decisions: [{ question: '배포 노트에 적을 한 줄 요약을 입력해 주세요.', labels: [], recommended: [], multi: false }],
      },
    ],
    flows: { total: 38, fromBot: 38, toBot: 38 },
    agents: { agent: 5, worker: 6 },
    score: { working: 4, byProvider: { claude: 1, codex: 2, antigravity: 1 }, needsYou: 3, blocked: 1, failed: 2 },
    signals: ONE_OF_EACH,
    homeBots: 12,
  },
}

function snapshotOf(scenario: Scenario): Snapshot {
  const { raw, baseTime } = loadRaw(scenario)
  return build(raw, null, baseTime, null)
}

for (const scenario of SCENARIOS) {
  test(`${scenario}: the snapshot holds the hand-counted bots, items, decisions, flows, agents and score`, () => {
    const want = EXPECTED[scenario]
    const snap = snapshotOf(scenario)
    const botName = new Map(snap.bots.map((b) => [b.id, b.name]))

    assert.equal(snap.bots.length, want.bots, 'bots')
    assert.equal(snap.bots.filter((b) => b.home).length, want.homeBots, 'bots with a home workspace')

    assert.equal(snap.items.length, want.open, 'open items')
    const byStatus = { needs_you: 0, in_progress: 0, waiting: 0, planned: 0 }
    for (const item of snap.items) byStatus[item.status]++
    assert.deepEqual(byStatus, want.byStatus, 'open items by status')

    const needsYou = snap.items
      .filter((i) => i.status === 'needs_you')
      .map((i) => ({
        bot: botName.get(i.botId),
        title: i.title,
        text: i.question?.text,
        decisions: (i.question?.decisions ?? []).map((d) => ({
          question: d.question,
          labels: d.replies.map((r) => r.label),
          recommended: d.replies.filter((r) => r.recommended).map((r) => r.label),
          multi: d.multi,
        })),
      }))
    assert.deepEqual(needsYou, want.needsYou, 'needs-you items, oldest first')

    assert.equal(snap.flows.length, want.flows.total, 'flows')
    assert.equal(snap.flows.filter((f) => f.from.kind === 'bot').length, want.flows.fromBot, 'senders resolved to a bot')
    assert.equal(snap.flows.filter((f) => f.to.kind === 'bot').length, want.flows.toBot, 'receivers resolved to a bot')

    assert.equal(snap.agents.filter((a) => a.kind === 'agent').length, want.agents.agent, 'agents')
    assert.equal(snap.agents.filter((a) => a.kind === 'worker').length, want.agents.worker, 'workers')

    assert.deepEqual(snap.score, want.score, 'scoreboard')
    assert.deepEqual(snap.signals.map((s) => s.kind), want.signals, 'signals')
  })

  test(`${scenario}: the snapshot is byte-for-byte the committed expected file`, () => {
    const actual = JSON.stringify(snapshotOf(scenario), null, 2) + '\n'
    assert.equal(actual, readFileSync(expectedPath(scenario), 'utf8'))
  })
}

test('the expected snapshots hold only demo bot names and fake UUIDs', () => {
  for (const scenario of SCENARIOS) {
    const file = `test/expected/snapshot-${scenario}.json`
    const content = readFileSync(expectedPath(scenario), 'utf8')
    assert.deepEqual(checkAnonymity(file, content), [], file)
    const snap = JSON.parse(content) as Snapshot
    for (const bot of snap.bots) assert.match(bot.name, DEMO_BOT_NAME, `${file}: bot name`)
  }
})
