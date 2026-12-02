# orca-bot-board v1 상세 설계

Orca 봇들의 상태를 오른쪽 사이드바 패널 하나에서 보는 **읽기 전용** 플러그인입니다. 어떤 봇 구조든(평면, 허브, 다단 계층, 양방향·메시, 고립) 설정 없이 보여 주고, 사용자가 보드 안에서 드래그로 배치를 고칠 수 있습니다.

- 대상 환경: Orca 1.4.259 이상(확인은 1.4.277), 호스트 API 1.7 이상. Windows를 1순위로 확인하고 macOS·Linux는 같은 코드로 동작하게 만듭니다.
- 이 문서의 예시 이름(`hub`, `bot-a`, `worker-1`)은 모두 가짜입니다.

## 1. 한눈에 보기

### 1.1 하는 일

| 화면 | 답하는 질문 |
|---|---|
| **결정 대기** | 지금 내 답이 필요한 것은 무엇인가 |
| **봇 보드** (관계 그래프 / 상태 목록) | 누가 누구에게 일을 넘기고, 각자 지금 무엇을 하는가 |
| **최근 흐름** | 봇 사이에 최근 어떤 위임·질의·보고가 오갔는가 |

여기에 위쪽 스코어보드, 아래쪽 상태바 뱃지, 수동 새로고침과 마지막 갱신 시각이 붙습니다.

### 1.2 하지 않는 일

- 봇에게 답하지 않습니다. 항목·메일·작업자·자동화를 만들거나 고치지 않습니다.
- 터미널에 입력하지 않습니다. 권한 확인을 대신 누르지 않습니다.
- 네트워크 요청을 하지 않습니다. 사용 기록을 모으지 않습니다.
- 자기 저장소(`storage:own`) 밖에 파일을 쓰지 않습니다.

### 1.3 핵심 결정

| 결정 | 이유 |
|---|---|
| 패널은 **HTML 패널**(`ui: "html"`), TypeScript 모듈을 빌드 없이 로드 | Orca 컴포넌트 패널은 DOM을 그리지 않아 드래그와 그래프 선을 만들 수 없음 |
| 데이터는 `orca` CLI의 읽기 명령으로만 읽음 | 플러그인 API에 봇·항목·메일을 읽는 호출이 없음 |
| CLI 데이터 읽기는 **토큰 버킷 하나**를 지나야만 나감 | 봇 수와 상관없이 분당 호출 수에 상한을 두기 위해 |
| 패널이 열려 있는지·보이는지에 따라 폴링 간격을 바꿈 | 패널을 닫았을 때 부하를 줄이기 위해 |
| 보드 모델은 **주 계층(트리 뼈대) + 보조 관계선 + 그룹** | 어떤 구조든 그릴 수 있으면서 드래그 편집 규칙이 단순해짐 |
| 레이아웃을 쓰는 쪽은 worker 하나 | 저장소 파일이 통째로 다시 써지므로 패널 여러 개가 서로 덮어쓰는 것을 막기 위해 |
| 의존성 0개, 빌드 단계 없음 | 설치할 때 읽고 검토할 코드가 전부 저장소에 있도록 |

## 2. 요구사항 대응

| 요구사항 | v1 | 절 |
|---|---|---|
| 결정 대기 모아 보기, Waiting과 구분, 질문 전문·맥락·선택지 펼치기, 클릭하면 봇으로 이동 | 포함 | 3.2, 10 |
| 유향 그래프 + 그룹 모델, 다섯 구조 표현 | 포함 | 6 |
| 관계 자동 추론, 구조에 따른 자동 레이아웃 | 포함 | 6.2, 6.4 |
| 드래그로 상하 연결·그룹 이동·순서 변경 | 포함 | 7 |
| 그룹 생성·이름 변경·삭제 | 포함 | 7 |
| 편집 결과 저장, 잠금 토글, 자동 추론으로 초기화, 미배치 구역 | 포함 | 5.3, 7 |
| 관계 그래프 뷰 ↔ 상태 목록 뷰 전환 | 포함 | 3.3 |
| 최근 흐름 | 포함 | 3.4 |
| 미니 스코어보드(실행 중·결정 대기·실패/막힘, 클릭하면 필터·이동) | 포함 | 3.1 |
| 상태바 뱃지, 패널 토글 명령 | 포함 | 3.5 |
| 읽기 전용 CLI 허용목록, 쓰기 명령을 막는 자동 테스트 | 포함 | 12.1, 15 |
| 익명 데모 데이터와 그 테스트 | 포함 | 12.4, 15 |
| 무빌드 구조 | 포함 | 4 |
| 라이트·다크 테마, `prefers-reduced-motion` | 포함 | 14 |
| 평소에는 조용한 오류 머리줄 | 포함 | 11 |
| 봇 아바타, 마스코트 SVG와 안전성 필터 | 포함 | 12.3 |
| 패널 가시성에 따른 폴링, 수동 새로고침, 마지막 갱신 시각 | 포함 | 8 |
| 연결 항목 느슨하게 묶어 보기(옵션) | 포함(기본 끔) | 6.6 |
| 정체·이상 신호 강조 | 포함 | 6.5 |
| 한국어·영어 문자열 테이블, 기본 한국어 | 포함 | 14 |
| Orca 알림과 겹치지 않는 알림 | 포함(기본 끔) | 13 |
| 특정 항목·특정 채팅을 바로 열기 | **불가** | 10 |
| 넓은 패널용 층별 그래프 배치 | 포함 권장(미룰 수 있음) | 6.4 |
| 보조 관계선을 손으로 추가·숨김 | v2 | 16 |
| 그룹 안의 그룹 | v2 | 16 |
| 마스코트 색·옷 입히기 | v2 | 16 |

## 3. 화면 구성

패널 폭은 좁습니다(보통 300~500px). 모든 화면은 세로로 읽히게 만들고, 넓을 때만 가로 배치를 씁니다.

```
┌──────────────────────────────────────────┐
│ ▶3 실행  claude 2 · codex 1  ?2 결정  !1 막힘 │  스코어보드
│ [결정 대기 2] [봇 보드] [최근 흐름]   ⟳ 12초 전 │  탭 · 새로고침 · 갱신 시각
├──────────────────────────────────────────┤
│ (오류가 있을 때만) 항목 목록을 3분째 못 읽음      │  조용한 머리줄
├──────────────────────────────────────────┤
│                 선택한 화면                 │
└──────────────────────────────────────────┘
```

### 3.1 스코어보드

- 칸: **실행 중**(일하는 에이전트 수), 프로바이더별 실행 중(0인 프로바이더는 숨김), **결정 대기**(Needs you 항목 수), **막힘**(권한 확인·blocked 상태 에이전트), **실패**(실패한 작업자·자동화).
- 숫자를 누르면
  - 결정 대기 → 결정 대기 탭으로 이동
  - 그 밖 → 봇 보드의 상태 목록 뷰로 가서 해당 조건으로 걸러 보여 줌
- 프로바이더는 이름과 단순한 도형으로만 표시합니다. 타사 로고를 넣지 않습니다.

### 3.2 결정 대기

위에서부터 세 구역입니다. 구역 제목과 색으로 확실히 나눕니다.

1. **지금 답이 필요함 (Needs you)** — 봇과 상관없이 오래 기다린 것부터.
2. **기다리는 중 (Waiting)** — 외부·하위 봇·자동화를 기다리는 항목. 접혀 있고, 각 줄에 기다리는 이유(`wait.text`)를 보여 줍니다.
3. **이상 신호** — 정체·이상으로 판단한 항목(6.5).

결정 카드:

```
┌────────────────────────────────────────┐
│ (아바타) hub · 항목 42 · 35분째 기다림  ⚠ │
│ 배포 창을 언제로 잡을까요?                │  ← 질문(여러 개면 "1/3")
│ [오늘 저녁 ★] [내일 오전] [다음 주]        │  ← 선택지(★ 추천). 누를 수 없는 표시
│ ▸ 전문 보기                              │  ← 맥락·모든 질문·선택지 설명
│ ▸ 지난 대화 보기                          │  ← 누를 때만 그 항목 하나를 더 읽음
│ [봇으로 이동]  [항목 번호 복사]            │
└────────────────────────────────────────┘
```

- 선택지는 **표시일 뿐 답하는 버튼이 아닙니다.** 모양도 버튼처럼 보이지 않게 합니다. 답은 Orca의 항목 화면에서 합니다.
- "전문 보기"는 이미 받은 `question.text`와 `decisions`를 펼칩니다. 추가 호출이 없습니다.
- "지난 대화 보기"는 `bot item show`를 그 항목에 한 번 부릅니다(8.4).
- 카드나 [봇으로 이동]을 누르면 그 봇의 홈 작업공간을 엽니다(10).

### 3.3 봇 보드

오른쪽 위에서 **관계 그래프 / 상태 목록**을 바꿉니다.

**관계 그래프 뷰**

```
[편집 🔒]  [그룹 +]  [자동 추론으로 초기화]        허브형 · 봇 6

▾ 그룹: 운영
  ● hub              실행 중 · 결정 1
  ├─ ● bot-a         대기 중
  │   └─ ● worker-1  실행 중
  └─ ● bot-b         ⚠ 막힘
▾ 그룹 없음
  ● bot-c  ⇄  ● bot-d                 ← 서로 주고받는 사이(보조 관계선)
▾ 미배치 (1)
  ● bot-e            추정 상위: hub
```

- 노드 한 줄: 아바타, 이름, 프로바이더, 상태 요약(실행 중 수, 결정 대기 수, 이상 신호), 마지막 활동 시각.
- 노드를 누르면 봇 카드가 펼쳐집니다: 지금 하는 일, 열린 항목(상태별), 시작한 작업자, 다음 자동화, 마지막으로 한 말(첫 줄).
- 선은 두 종류입니다.
  - **주 계층선**(실선): 상위 → 하위. 배치를 결정합니다.
  - **보조 관계선**(점선): 주 계층 밖에서 관측된 위임·질의. 양방향이면 양쪽 화살표. 보기 옵션으로 끌 수 있습니다.
- 위쪽에 지금 구조를 한 단어로 보여 줍니다(평면형, 허브형, 계층형, 메시형, 혼합).

**상태 목록 뷰**

- 봇을 상태 우선순위로 한 줄씩: 결정 대기 → 막힘·실패 → 실행 중 → 기다리는 중 → 쉬는 중.
- 스코어보드에서 넘어온 조건으로 걸러집니다. 조건은 칩으로 보이고 지울 수 있습니다.
- 봇 아래에 그 봇의 에이전트·작업자를 들여 써서 보여 줍니다.

### 3.4 최근 흐름

- `orchestration inbox`의 최근 메일을 시간순으로 보여 줍니다.
- 한 줄: `보낸 쪽 → 받는 쪽`, 종류(위임·질의·보고·완료), 제목, 본문 첫 줄, 시각.
- 봇으로 풀리지 않는 주소는 종류로 표시합니다("작업자", "지휘 편지함", "항목 알림").
- 같은 두 봇 사이의 연속된 메일은 접습니다("bot-a → hub 보고 4건").
- 위에 요약 한 줄: "지난 1시간: 위임 5 · 질의 2 · 보고 14".
- 읽은 범위가 최근 N건뿐이라는 것을 아래에 밝힙니다("최근 40건 기준").

### 3.5 상태바와 명령

- 상태바 항목 하나: 평소 `봇 보드`, 결정 대기가 있으면 `결정 2`(강조색), CLI를 못 읽으면 경고색. "결정 대기 수"는 최신 스냅숏의 `score.needsYou`, "CLI를 못 읽음"은 스냅숏 `sources`에서 봇 목록(`bots`)이나 메일(`inbox`)이 지금 실패 중인 것입니다.
- 글·색·툴팁이 직전과 같으면 `statusBar.update`를 부르지 않습니다. 글은 `language` 설정을 따릅니다(`auto`는 worker가 Orca 화면 언어를 읽을 수 없어 worker의 기본 로캘이 `ko`로 시작하면 한국어, 아니면 영어).
- 툴팁에는 **숫자만** 넣습니다. 항목 제목은 넣지 않습니다.
- 누르면 패널을 열고, 패널이 보이는 중이면 오른쪽 사이드바를 닫습니다.
- 명령 팔레트: "봇 보드 열기·닫기", "봇 보드 새로고침".

## 4. 아키텍처

```
┌───────────────── Orca 창 ─────────────────┐        ┌──────────── worker (Node) ────────────┐
│ 패널 (격리된 프레임, 네트워크 없음)            │        │                                        │
│                                            │ request │  Presence ──▶ Scheduler ──▶ OrcaReader │──▶ orca CLI
│  화면 3개 · 드래그 편집 · 자동 배치 계산      │◀──────▶│      ▲            │            (허용목록)│   (읽기 전용)
│  DOM은 textContent로만 만듦                 │  post   │      │            ▼                    │
│                                            │        │  패널 요청     SnapshotBuilder           │
└────────────────────────────────────────────┘        │                   │                    │
        상태바 뱃지 ◀── statusBar.update ──────────────│  BoardLayoutStore ┴─▶ storage:own       │
        작업공간·터미널 ◀── workspace.open 등 ─────────│  Navigator · Avatars · Notifier        │
                                                      └────────────────────────────────────────┘
```

### 4.1 모듈

각 모듈은 인터페이스가 작고 그 뒤에 많은 동작을 숨깁니다. 테스트는 이 인터페이스로만 합니다.

| 모듈 | 인터페이스 | 뒤에 숨기는 것 | 테스트용 이음매 |
|---|---|---|---|
| **OrcaReader** | `read(query) → Result` (`query`는 정해진 종류 9개 중 하나) | 실행 파일 찾기, 환경 만들기, 허용목록, shell 없는 실행, 시간 제한, JSON 해석, 오류 분류 | 프로세스 실행기(진짜 / 가짜) |
| **SnapshotBuilder** | `build(raw, relations, now) → Snapshot` (순수 함수) | 정규화, 주소 풀기, 관계 근거 수집, 이상 신호, 스코어보드, 글 자르기 | 없음(입력이 곧 테스트 자료) |
| **Scheduler** | `setPresence(p)`, `setSettings(s)`, `refreshNow()`, `notifyEvent(kind)`, `onRaw(cb)`, `stop()` | 토큰 버킷, 단계별 간격, 돌아가며 읽기, 급한 봇 우선, 실패 시 물러서기, 한가할 때 늘리기 | 시계(진짜 / 가짜), OrcaReader |
| **Presence** | `report(panelId)`, `state()` | 패널 소식 시각, 시간 초과 판정, 패널 여러 개 합치기 | 시계 |
| **BoardLayout** | `applyEdit(layout, op) → layout`, `resolveBoard(graph, layout) → BoardView` (둘 다 순수 함수) | 순환 방지, 미배치 판정, 사라진 봇 처리, 자동 배치의 구체화 | 없음 |
| **BoardLayoutStore** | `load()`, `apply(baseRev, op)`, `onChange(cb)` | 저장, 버전 올리기, 이전 형식 옮기기, 되돌리기용 사본 | 저장소(Orca / 메모리) |
| **Navigator** | `go(target) → { how }` | id 찾기, 경로 맞추기, 터미널 포커스 후 작업공간 열기 순서 | 호스트 호출 |
| **Avatars** | `get(keys) → dataUri \| null` | `bot.json` 읽기, 마스코트 찾기, 형식·크기·안전성 검사, 캐시 | 파일 읽기 |

- `worker.ts`는 이 모듈들을 잇기만 합니다.
- 패널은 `protocol.ts`의 요청·이벤트만 압니다. worker 안의 모듈을 직접 알지 못합니다.
- 자동 배치 계산(6.4)은 패널에서 합니다. 폭을 아는 쪽이 패널이기 때문입니다. 계산 자체는 DOM을 모르는 순수 모듈이라 Node에서 테스트합니다.

### 4.2 파일 구조

```
orca-plugin.json
README.md  LICENSE  CHANGELOG.md
tsconfig.json                    # .orca/types 를 extends
.gitattributes  (* -text)        .gitignore  (.orca/  .local/)
src/
  worker.ts                      # activate(): 모듈을 잇기만 함
  protocol.ts                    # 패널↔worker 요청·이벤트와 DTO 타입
  reader/
    allowlist.ts                 # 명령 모양이 적힌 유일한 곳
    orca-exe.ts                  # 실행 파일 찾기
    child-env.ts                 # 자식 프로세스 환경
    orca-reader.ts               # OrcaReader
  model/
    guards.ts                    # CLI 출력의 느슨한 해석(모르는 필드는 버림)
    snapshot.ts                  # SnapshotBuilder
    relations.ts                 # 관계 근거 누적과 감쇠
    signals.ts                   # 정체·이상 신호
    correlate.ts                 # 연결 항목 묶기(옵션)
  schedule/
    bucket.ts  scheduler.ts  presence.ts
  board/
    layout.ts                    # applyEdit, resolveBoard
    layout-store.ts
  navigate.ts  avatars.ts  notify.ts  status-bar.ts  open-panel.ts
  requests.ts                    # 패널 요청 처리기: 입력 검사 → 처리 → JSON 응답
  raw-input.ts                   # 읽은 결과를 RawInput으로 모으기, Scheduler의 계획 입력
  settings.ts                    # 설정 읽기와 범위 검사(5.4)
  refresh-progress.ts            # refresh.progress 세기(8.4)
  shared/                        # 패널과 worker가 함께 쓰는 순수 모듈
    auto-layout.ts               # 구조 판별, 좁은 폭 트리, 넓은 폭 층별 배치
    i18n/  index.ts  ko.ts  en.ts
    text.ts                      # 자르기, 시간 표현
  panel/
    index.html  panel.css
    main.ts                      # 시작, presence, 테마
    store.ts                     # 패널 상태
    dom.ts                       # 요소 만들기 도우미(textContent 전용)
    drag.ts                      # 포인터 이벤트 드래그
    views/  scoreboard.ts  decisions.ts  board-graph.ts  board-list.ts  flows.ts  header.ts
  worker.test.ts                 # orca plugin test
demo/
  fixtures/*.json                # 익명 가짜 데이터
  make-fixtures.ts
test/
  *.spec.ts                      # node --test
docs/
  design.md  adr/
```

- `package.json`이 없습니다. 의존성도 설치 스크립트도 없습니다.
- TypeScript는 Orca가 불러올 때 타입을 지워 실행합니다. Node 테스트도 타입 제거로 바로 실행합니다(Node 22.18 이상, 24 권장).

### 4.3 매니페스트

```json
{
  "manifestVersion": 2,
  "id": "bot-board",
  "name": "Bot Board",
  "version": "0.1.0",
  "engines": { "orca": ">=1.4.259" },
  "execution": "trusted-worker",
  "pluginApi": 1,
  "main": "src/worker.ts",
  "contributes": {
    "panels": [{ "id": "board", "title": "Bot Board", "icon": "bot", "entry": "src/panel/index.html" }],
    "commands": [
      { "id": "togglePanel", "title": "Bot Board: open or close" },
      { "id": "refresh", "title": "Bot Board: refresh" }
    ],
    "statusBarItems": [{ "id": "board", "text": "Bot Board", "icon": "bot", "command": "togglePanel" }],
    "events": [{ "on": "agent.status.changed" }, { "on": "workspace.created" }, { "on": "workspace.removed" }],
    "settings": [ … 5.4 … ]
  },
  "capabilities": [
    { "kind": "storage:own" },
    { "kind": "settings:own" },
    { "kind": "workspace:read" },
    { "kind": "agent:read" },
    { "kind": "workspace:write" },
    { "kind": "notifications:show" }
  ]
}
```

| 권한 | 쓰는 곳 |
|---|---|
| `storage:own` | 레이아웃·그룹, 관계 근거 집계, 알림 중복 방지 키, 화면 설정 |
| `settings:own` | 5.4의 설정 읽기 |
| `workspace:read` | 이동할 작업공간 id 찾기(`workspace.list`), 작업공간 생성·삭제 이벤트 |
| `agent:read` | 에이전트 상태 변화 이벤트(다시 읽을 때를 알기 위해) |
| `workspace:write` | 클릭 이동(`workspace.open`, `terminal.focus`), 사이드바 닫기(`commands.run`). 그 밖에는 쓰지 않음 |
| `notifications:show` | 오래 기다린 결정 알림(기본 끔). 이 기능을 빼면 권한도 뺌 |

- `events` 항목의 키는 `on`입니다. 검증기는 `event` 키를 거절합니다([ADR 0001](adr/0001-panel-facts.md) X1).
- `workspace:write`의 승인 문구는 실제 쓰임보다 넓습니다(이름 변경, 프로젝트 숨기기 등 포함). 이 플러그인이 쓰는 호출 세 가지를 README에 밝히고, 그 밖의 호출이 코드에 없는지 테스트로 지킵니다(15).
- 상태바 항목이 있으면 Orca가 worker를 플러그인이 켜져 있는 내내 살려 둡니다. 그래서 패널을 닫았을 때의 동작(8.2)을 플러그인이 정합니다.

## 5. 데이터 스키마

### 5.1 정규화 모델 (worker → 패널)

패널이 받는 것은 이 `Snapshot` 하나입니다. CLI 원본은 worker 밖으로 나가지 않습니다.

```ts
type Snapshot = {
  rev: number                 // 내용이 바뀔 때만 올라감
  builtAt: number             // epoch ms
  sources: SourceStatus[]     // 무엇을 언제 읽었고 무엇이 실패했는지
  bots: Bot[]
  items: Item[]               // 열린 항목만(needs_you, in_progress, waiting, planned)
  agents: Agent[]             // 작업공간의 에이전트와 감독 작업자
  automations: Automation[]
  flows: Flow[]               // 최근 메일, 최신순
  graph: { edges: Edge[]      // 추론한 관계
           structure: 'flat' | 'hub' | 'layered' | 'mesh' | 'mixed' }   // 구조 이름(6.3)
  signals: Signal[]           // 정체·이상
  score: Score
  truncated: { items: boolean; flows: boolean; agents: boolean; automations: boolean
               questions: boolean }   // questions: 결정 대기 질문 일부를 400자로 줄임
}

type Bot = {
  id: string                  // UUID
  name: string
  provider: string            // 'claude' | 'codex' | ...
  paused: boolean
  specialty: string           // 150자까지
  avatarKey: string | null    // 'mascot:A1' | 'upload:<봇 id>:<버전>' | null
  fallback: string            // 그림이 없을 때 보여 줄 글자(이모지 또는 이름 첫 글자)
  home: boolean               // 홈 작업공간을 찾았는지(이동 가능 여부)
  counts: { needsYou: number; inProgress: number; waiting: number; planned: number }
  working: number             // 일하는 에이전트 수
  lastActivityAt: number | null
  lastSaid: string | null     // 160자까지
}

type Item = {
  uid: string; number: number; botId: string
  title: string               // 140자까지
  status: 'needs_you' | 'in_progress' | 'waiting' | 'planned'
  chat: { id: string; kind: 'home' | 'chat'; title: string }
  madeByBotId: string | null
  question: null | {
    eventId: string
    text: string              // 전문. 4000자까지, 넘으면 잘렸다는 표시
    gist: string
    decisions: { question: string; replies: { label: string; detail?: string; recommended: boolean }[]; multi: boolean }[]
  }
  wait: null | { text: string; at: number }   // 실측 모양(ADR 0001 X5). `{ note }`가 아님
  links: { kind: 'dispatch' | 'pr' | 'automation' | 'url'; ref: string; state?: string; title?: string }[]   // 'url'은 실측에서 확인(ADR 0001 F16)
  lastActivityAt: number; createdAt: number
  related: string[]           // 묶어 보기가 켜져 있을 때 연결된 항목 uid. 확실한 것부터
  relatedConfidence?: Record<string, 'high' | 'medium' | 'low'>   // related의 uid별 확실한 정도(6.6). related가 비면 없음
}

type Agent = {
  key: string                 // 패널이 이동을 요청할 때 쓰는 불투명한 키
  botId: string | null        // 어느 봇 아래인지(모르면 null)
  kind: 'agent' | 'worker'
  provider: string
  state: 'working' | 'blocked' | 'waiting' | 'done' | 'failed' | 'unknown'
  title: string               // 120자까지
  workspace: string           // 표시 이름
  since: number | null
  canFocus: boolean
}

type Automation = { id: string; name: string; botId: string | null; enabled: boolean
                    nextRunAt: number | null; lastRunAt: number | null; lastRun: 'ok' | 'skipped' | 'failed' | 'unknown' }

type Flow = {
  id: string; at: number
  kind: 'handoff' | 'question' | 'status' | 'worker_done' | 'other'
  from: Party; to: Party
  subject: string             // 120자까지
  firstLine: string           // 160자까지
  itemNumbers: number[]
}
type Party = { kind: 'bot'; botId: string } | { kind: 'run' | 'worker' | 'items' | 'terminal' | 'unknown' }

type Edge = {
  from: string; to: string    // 봇 id. from 이 to 에게 일을 넘김
  kind: 'delegates' | 'asks'
  score: number               // 감쇠를 반영한 근거 점수
  mutual: boolean             // 반대 방향 근거도 비슷하게 있음
  primary: boolean            // 주 계층 관계선(6.2). 나머지는 보조 관계선
  lastAt: number
}

type Signal = { kind: 'stale-needs-you' | 'orphan-in-progress' | 'failed-automation' | 'failed-worker'
                    | 'blocked-agent' | 'long-waiting'
                botId: string | null; itemUid?: string; agentKey?: string; automationId?: string; since: number
                thresholdMinutes?: number }   // stale-needs-you를 판정한 기준(분)

type Score = { working: number; byProvider: Record<string, number>; needsYou: number; blocked: number; failed: number }

type SourceStatus = { source: SourceKind; ok: boolean; lastOkAt: number | null
                      error: null | { code: string; message: string }   // message 는 160자까지, 경로는 가림
                      coverage?: { done: number; total: number } }       // 봇별로 읽는 것의 진행 정도
```

**글 자르기 원칙**

- 패널로 가는 글은 위 길이로 자릅니다. 결정 대기 질문만 전문을 보냅니다(결정에 필요하므로).
- 프롬프트, 도구 입력, 터미널 미리보기, 자동화 프롬프트·사전 확인 명령, 로컬 경로는 패널로 보내지 않습니다.
- `Snapshot` 전체가 800 KiB를 넘으면 들어갈 때까지 아래 순서로 줄입니다. `flows`·`agents`·`automations`·`items`·`questions`를 줄인 것은 `truncated`에 표시하고, 연결과 신호는 표시가 없습니다. 패널↔worker 응답 한도는 1 MiB입니다.
  1. 항목 사이의 연결(6.6): 덜 확실한 것부터, 같으면 오래된 항목의 것부터. 양쪽 항목에서 함께 뺌
  2. `flows`: 오래된 것부터
  3. `agents`: 일하지 않는 것부터, 같으면 오래된 것부터
  4. `automations`: 꺼진 것부터, 같으면 마지막 실행이 오래된 것부터
  5. `items`(Needs you 제외): 오래된 것부터. 빠진 항목으로 가는 연결도 뺌
  6. Needs you 질문: 오래된 항목부터 전문을 400자로 줄임. 항목과 선택지는 남김
  7. 신호(오래된 결정 대기 제외): 오래된 것부터
- 봇, Needs you 항목, 오래된 결정 대기 신호는 빼지 않습니다. 이것만으로 800 KiB를 넘으면 넘은 채로 보냅니다.

### 5.2 관계 근거 집계 (저장)

inbox는 최근 N건만 보여 주므로, 그때그때 계산하면 관계가 창이 지나갈 때마다 바뀝니다. 그래서 근거를 **집계해 저장**합니다. 본문은 저장하지 않고 id와 숫자만 저장합니다.

```json
{
  "schema": 1,
  "lastSequence": 1749,
  "pairs": {
    "<봇 id A>|<봇 id B>": { "delegates": 6.5, "asks": 1.0, "lastAt": 1790000000000 }
  }
}
```

- 메일은 `sequence`가 `lastSequence`보다 큰 것만 한 번씩 반영합니다.
- 항목 근거(`madeBy`)는 센 항목 uid의 짧은 해시(64비트 FNV-1a, 16 hex)를 `seenItems`에 최근 2,000개까지 두어 한 번씩만 셉니다. uid 자체는 저장하지 않습니다.
- 점수는 반감기 7일로 줄어듭니다. 0.25 아래로 내려간 쌍은 지웁니다. 쌍은 500개까지 둡니다.
- 저장 키는 `relations.v1`, 바뀌었을 때만 60초에 한 번까지 씁니다.
- 봇 목록을 읽었고 그 안의 **모든 봇의 채팅을 한 번 이상 읽은**(성공이든 실패든) 뒤부터 갱신합니다. 메일은 한 번만 세므로, 채팅을 모르는 봇이 있을 때 갱신하면 그 봇의 메일이 쓰이지 못한 채 지나갑니다. 새 봇이 목록에 들어오면 그 봇의 채팅을 읽을 때까지 갱신을 멈추고 앞선 관계를 계속 보여 줍니다.
- 그 뒤에 온 관계 메일(`handoff`·`status`·`question`)에 **올 때** 누구인지 모르는 주소가 있으면 그 메일과 그보다 뒤 `sequence`의 메일을 **한 바퀴** 미룹니다. 한 바퀴는 메일이 온 뒤 처음 성공한 봇 목록을 읽고, 그 목록이 바로 앞 목록과 달리 새로 보여 주거나 채팅 수가 다르다고 한 봇의 채팅을 모두 시도할 때까지입니다. 그 전에 바뀐 채팅 수나 그 뒤의 목록이 바꾼 것은 기다리지 않고, 기다리던 봇이 목록에서 빠지면 그 봇도 기다리지 않습니다. 같은 채팅을 두 봇이 가질 수 있어, 도중에 누구인지 알게 되어도 한 바퀴를 끝까지 기다립니다. 미루는 동안 온 관계 메일은 `sequence`로 겹치지 않게 500건까지 들고 있습니다. 한 바퀴 뒤에도 모르는 주소(삭제된 봇, 외부 주소)는 더 기다리지 않습니다. 같은 수로 채팅이 바뀐 봇은 채팅 수로 알 수 없고 메일보다 먼저 관측된 변경은 기다리지 않으므로, 아직 읽지 못한 그 새 채팅의 메일은 빠질 수 있습니다.
- 갱신은 한 번에 하나씩, 읽은 순서대로 하고 끝날 때마다 스냅숏을 다시 냅니다. 저장에 실패하면 로그만 남기고 다음 갱신에서 다시 합니다.
- 데모 모드(`demoData`)에서는 저장소를 쓰지 않고 데모 자료에서 바로 추론합니다.

### 5.3 레이아웃 저장 형식

저장 키 `layout.v1`. 봇 100개·그룹 20개일 때 약 20 KB입니다(값 하나 한도 256 KiB).

```json
{
  "schema": 1,
  "rev": 12,
  "updatedAt": 1790000000000,
  "mode": "manual",
  "locked": true,
  "groups": [
    { "id": "g-1", "name": "운영", "collapsed": false },
    { "id": "g-2", "name": "실험", "collapsed": true }
  ],
  "bots": {
    "<봇 id>": { "parent": null,       "group": "g-1", "order": 0, "lastSeenAt": 1790000000000 },
    "<봇 id>": { "parent": "<봇 id>",  "group": null,  "order": 0, "lastSeenAt": 1790000000000 }
  }
}
```

| 필드 | 뜻 |
|---|---|
| `mode` | `auto`: `bots`가 비어 있고 매번 추론으로 배치. `manual`: `bots`에 적힌 대로 배치 |
| `locked` | 잠금. 잠겨 있으면 드래그가 되지 않음. 기본 잠김 |
| `groups` | 배열 순서가 화면 순서. 그룹 안의 그룹은 없음 |
| `bots[id].parent` | 주 계층의 상위 봇. 없으면 뿌리 |
| `bots[id].group` | 뿌리 봇만 가짐. 하위 봇은 뿌리의 그룹을 따름 |
| `bots[id].order` | 같은 상위(또는 같은 그룹의 뿌리들) 안에서의 순서 |
| `bots[id].lastSeenAt` | 마지막으로 봇 목록에 있던 때 |

규칙:

- **자동 → 수동**: 편집 모드에서 처음 고치는 순간, 그때의 자동 배치를 `bots`에 그대로 옮겨 적은 다음 고친 내용을 반영합니다. 그래서 고치지 않은 봇의 자리가 바뀌지 않습니다.
- **미배치**: `manual`인데 봇 목록에는 있고 `bots`에는 없는 봇입니다. "미배치" 구역에 추정 상위와 함께 보여 줍니다.
- **사라진 봇**: 항목은 30일 두었다가 지웁니다. 그 사이 다시 나타나면 원래 자리로 돌아갑니다. 상위가 사라진 봇은 같은 그룹의 뿌리로 보여 줍니다(저장값은 그대로).
- **초기화**: `mode: auto`, `bots: {}`, `groups: []`로 돌립니다. 직전 상태는 `layout.backup.v1`에 한 벌 남겨 한 번 되돌릴 수 있습니다.
- **형식 변경**: `schema`가 다르면 옮기는 함수를 거칩니다. 모르는 더 새 형식이면 읽기 전용으로 자동 배치를 보여 주고 덮어쓰지 않습니다.

### 5.4 저장소 키와 설정

**저장소(`storage:own`)** — 키-값 JSON, 값 하나 256 KiB·키 1024개·전체 5 MiB까지. 쓸 때마다 파일 전체가 다시 써지므로 모두 모아서 씁니다.

| 키 | 쓰는 쪽 | 내용 |
|---|---|---|
| `layout.v1` | worker | 5.3 |
| `layout.backup.v1` | worker | 초기화 직전 레이아웃 한 벌 |
| `relations.v1` | worker | 5.2 |
| `notify.v1` | worker | 이미 알린 키 `"<항목 uid>:<질문 이벤트 id>"`와 시각, 500개까지 |
| `ui.v1` | 패널 | 마지막 탭, 보드 뷰, 접은 구역, 보조선 표시 여부 |

메일·항목의 글은 어느 키에도 저장하지 않습니다.

**설정(`settings:own`)** — 아무것도 정하지 않아도 동작합니다. 매니페스트 검증기가 설정 항목의 `oneOf`·`anyOf`·`exclusiveMinimum`을 거절하고 `enum` 항목은 64개까지만 받으므로, "0 또는 60~600"(정수 542개) 같은 범위는 매니페스트로 나타낼 수 없습니다([ADR 0001](adr/0001-panel-facts.md) X2).

| 키 | 기본 | 범위 | 뜻 |
|---|---|---|---|
| `language` | `ko` | `ko`, `en`, `auto` | 패널 언어. `auto`는 Orca 화면 언어를 따름 |
| `visibleSeconds` | 20 | 15~120 | 패널이 보일 때 한 바퀴 간격 |
| `backgroundSeconds` | 60 | 0~600 | 패널이 안 보일 때 간격. 0이면 읽지 않음. 설정 화면은 0~600을 받고 1~59는 Scheduler가 60으로 봄(#7은 값만 넘김) |
| `staleNeedsYouMinutes` | 30 | 5~1440 | 결정 대기를 "오래됨"으로 보는 기준 |
| `notifyStaleDecisions` | 꺼짐 | — | 오래 기다린 결정을 알림으로 알려 줌(13) |
| `correlateItems` | 꺼짐 | — | 연결 항목 묶어 보기(6.6) |
| `animations` | `system` | `system`, `off` | `off`면 항상 움직임 없음 |
| `demoData` | 꺼짐 | — | 가짜 데이터로 화면만 보여 줌. CLI를 부르지 않음 |
| `orcaCli` | 비움 | 절대 경로 | `orca` 실행 파일이 특이한 곳에 있을 때만 |
| `orcaDataDir` | 비움 | 절대 경로 | Windows에서 사용자 데이터 폴더(`APPDATA`) 추정이 틀릴 때만 |

## 6. 보드 모델: 관계, 구조, 배치

### 6.1 모델

- **노드**: 봇.
- **주 계층**: 봇마다 상위가 0개 또는 1개. 순환이 없습니다. 배치의 뼈대입니다.
- **보조 관계선**: 주 계층에 들어가지 않은 관측 관계. 방향이 있고 양방향일 수 있습니다. 배치에는 영향을 주지 않고 선으로만 그립니다.
- **그룹**: 뿌리 봇들을 묶는 이름 붙은 칸. 하위 봇은 뿌리를 따라갑니다.

전체는 유향 그래프(주 계층 + 보조 관계선)에 그룹이 얹힌 모양입니다. 주 계층을 따로 둔 이유는 두 가지입니다. 양방향·메시 구조에서도 배치가 흔들리지 않고, "드래그해서 아래에 넣기"가 무슨 뜻인지 분명해집니다.

| 구조 | 주 계층 | 보조 관계선 | 화면 |
|---|---|---|---|
| 평면형 | 모두 뿌리 | 없음 | 한 줄씩 나열 |
| 허브형 | 뿌리 1, 나머지가 그 하위 | 거의 없음 | 허브 아래로 가지 |
| 다단 계층 | 깊이 2 이상 | 층을 건너뛰는 위임 | 들여 쓴 트리 |
| 양방향·메시형 | 서로 주고받는 봇은 같은 층의 형제 | 양쪽 화살표 | 나란히 두고 점선으로 이음 |
| 고립 봇 | 뿌리 | 없음 | "연결 없음" 구역 |

### 6.2 관계 자동 추론

근거와 가중치입니다. 방향은 "일을 넘기는 쪽 → 받는 쪽"입니다.

| 근거 | 방향 | 점수 |
|---|---|---|
| A의 채팅이 B의 채팅에 위임 메일(handoff)을 보냄 | A → B (`delegates`) | 3 |
| B의 채팅이 A의 채팅에 보고 메일(status)을 보냄 | A → B (`delegates`) | 1 |
| B의 항목을 A가 만들어 줌(`madeBy`) | A → B (`delegates`) | 3 |
| 메일 payload에 요청한 봇 이름이 A로 적혀 있고 받는 쪽이 B | A → B (`delegates`) | 2 (주소가 안 풀렸을 때만) |
| A의 채팅이 B의 채팅에 질의 메일(question)을 보냄 | A → B (`asks`) | 1 |

- 메일 주소는 `orca_session_id:<채팅 id>` 모양일 때 봇별 채팅 목록과 맞춰 봇으로 풉니다.
- 지휘 편지함(`run:…`)·작업자 주소는 봇으로 풀지 않습니다. 그 메일은 흐름 화면에는 나오지만 관계 근거로는 쓰지 않습니다.
- 봇이 시작한 작업자는 봇의 하위 노드가 아니라 **봇 카드 안의 목록**으로 보여 줍니다(작업자는 봇이 아닙니다).

**주 계층 고르기**

1. 쌍마다 `순점수(A→B) = delegates(A→B) − delegates(B→A)`를 구합니다.
2. 양쪽 점수가 모두 2 이상이고 차이가 큰 쪽의 30% 이내면 **서로 주고받는 사이**로 봅니다. 주 계층에 넣지 않고 보조 관계선(`mutual`)으로만 둡니다.
3. 봇 B의 상위 후보는 순점수가 2 이상인 A입니다. 그중 가장 높은 하나를 고릅니다. 동점이면 상위를 두지 않습니다.
4. 점수가 높은 쌍부터 차례로 붙이되, 붙이면 순환이 생기는 쌍은 건너뛰고 보조 관계선으로 둡니다.
5. 주 계층에 들어가지 않은 관계는 모두 보조 관계선이 됩니다.

결과가 결정적이도록 동점은 봇 id 순서로 풉니다. 주 계층 관계선은 `Edge.primary`가 `true`, 보조 관계선은 `false`입니다.

### 6.3 구조 판별

자동 배치일 때 위쪽에 보여 줄 이름입니다. 배치 알고리즘은 하나이고 이 이름은 표시용입니다.

| 이름 | 조건 |
|---|---|
| 평면형 | 관계가 하나도 없음 |
| 허브형 | 하위가 있는 봇이 하나이고, 연결된 봇의 60% 이상이 그 직속 하위 |
| 계층형 | 주 계층 깊이가 2 이상 |
| 메시형 | 서로 주고받는 쌍이 주 계층 관계보다 많음 |
| 혼합 | 그 밖 |

코드값(`Snapshot.graph.structure`)은 차례로 `flat`·`hub`·`layered`·`mesh`·`mixed`입니다.

### 6.4 자동 배치

패널 폭에 따라 둘 중 하나를 씁니다. 둘 다 같은 `BoardView`(그룹 → 뿌리 → 하위 순서가 정해진 트리와 보조 관계선 목록)를 입력으로 받습니다.

- **좁은 폭(420px 미만) — 들여 쓴 트리**
  - 한 줄에 봇 하나, 하위는 한 단계씩 들여 씁니다. 깊이 6을 넘으면 들여쓰기를 줄입니다.
  - 주 계층선은 왼쪽의 꺾인 선입니다.
  - 보조 관계선은 오른쪽 여백에 호(곡선)로 그립니다. 8개를 넘으면 선택한 봇의 것만 그립니다.
- **넓은 폭 — 층별 배치**
  - 뿌리를 위에, 하위를 아래 층에 둡니다. 한 층이 폭을 넘으면 줄을 바꿉니다.
  - 형제 순서는 선이 덜 엇갈리도록 위아래 층의 평균 위치로 두 번 정리합니다.
  - 서로 주고받는 봇은 같은 층에 붙여 둡니다.
- 공통
  - 형제 순서(자동): 결정 대기 있는 봇 → 실행 중 → 그 밖, 같으면 이름순. 수동일 때는 저장된 `order`.
  - 그룹은 세로로 쌓습니다. "연결 없음"과 "미배치"는 맨 아래입니다.
  - 봇 200개까지 한 번 계산에 16ms 안에 끝나는 것을 목표로 하고 테스트로 잽니다.

### 6.5 정체·이상 신호

| 신호 | 판정 | 보이는 곳 |
|---|---|---|
| 오래된 결정 대기 | Needs you이고 마지막 활동이 `staleNeedsYouMinutes`보다 오래됨 | 결정 카드 ⚠, 결정 대기 맨 위 |
| 작업자 없는 In progress | In progress인데 일하는 작업자 연결이 없고, 그 봇에 일하는 에이전트도 없고, 마지막 활동이 60분보다 오래됨 | 이상 신호 구역, 봇 노드 ⚠ |
| 실패한 자동화 | 마지막 실행 결과가 실패로 분류됨 | 이상 신호 구역, 봇 카드 |
| 실패한 작업자 | 감독 작업자 상태가 실패이거나 주의 표시에 실패·중단이 있음(최근 24시간) | 스코어보드 실패, 봇 카드 |
| 막힌 에이전트 | 에이전트 상태가 blocked(권한 확인 등) | 스코어보드 막힘, 봇 노드 |
| 오래 기다림 | Waiting이 24시간 넘음 | 기다리는 중 구역에서 약하게 표시 |

- 자동화의 마지막 실행 결과는 값 목록 전체를 확인하지 못했습니다. `completed` → 정상, `skipped…` → 건너뜀, 이름에 `fail`·`error`·`timeout`이 들어가면 실패, 그 밖은 "알 수 없음"으로 둡니다. 알 수 없는 값은 신호로 올리지 않습니다.
- 신호는 추정입니다. 화면에 "추정"이라고 밝히고 판정 기준을 툴팁에 적습니다.

### 6.6 연결 항목 묶어 보기 (옵션, 기본 끔)

여러 봇에 흩어진 같은 일의 항목을 느슨하게 이어 보여 줍니다. 합치지 않고 **칩으로 연결만** 표시합니다.

| 근거 | 확실한 정도 |
|---|---|
| 같은 PR 링크를 가짐 | 높음 |
| 같은 작업자(dispatch) 링크를 가짐 | 높음 |
| 한 봇이 다른 봇에게 만들어 준 항목(`madeBy`)이고, 만든 봇의 채팅이 가진 항목과 2분 안에 이어짐 | 중간 |
| 메일 payload가 두 항목을 함께 가리킴 | 중간 |
| 제목에 다른 항목 번호가 적혀 있음(`#42`, `item 42`) | 낮음 |

- 확실한 정도를 칩 모양으로 구분합니다(실선·점선).
- 숫자(결정 대기 수 등)는 묶음과 상관없이 항목 단위로 셉니다.
- 구조 가정이 없는 근거만 씁니다. 꺼 두면 계산하지 않습니다.

## 7. 보드 편집

### 7.1 잠금과 편집

- 기본은 **잠김**입니다. 잠겨 있으면 누르기는 "이동"이고 드래그는 되지 않습니다.
- [편집]을 누르면 편집 모드입니다. 노드에 손잡이가 보이고, 누르기는 "선택"이 됩니다.
- 편집 모드는 패널을 닫으면 다시 잠깁니다(`locked`는 저장하되 새로 열 때는 잠김으로 시작).

### 7.2 드래그 동작

포인터 이벤트로 직접 만듭니다(브라우저의 HTML 드래그 앤 드롭 API는 쓰지 않습니다).

| 놓는 곳 | 결과 | 편집 명령 |
|---|---|---|
| 다른 봇 위 | 그 봇의 하위가 됨(맨 끝) | `setParent` |
| 형제 사이의 틈 | 그 자리로 순서 변경(다른 상위의 틈이면 상위도 바뀜) | `setParent` + 위치 |
| 그룹 머리 | 뿌리가 되어 그 그룹으로 | `setGroup` |
| "그룹 없음" 구역 | 뿌리가 되고 그룹에서 빠짐 | `setGroup(null)` |
| 미배치 구역의 봇을 위 어디든 | 그 자리에 배치 | `place` |
| 그룹 머리를 다른 그룹 사이로 | 그룹 순서 변경 | `groupMove` |

- 하위가 있는 봇을 옮기면 하위도 함께 옮겨집니다.
- 자기 자신이나 자기 하위 아래로는 놓을 수 없습니다(놓을 수 없는 곳은 드래그 중에 흐리게 표시).
- 드래그 중에는 저장하지 않습니다. 놓았을 때 한 번 요청합니다.
- **키보드·메뉴로도 같은 일을 할 수 있습니다.** 편집 모드에서 노드 메뉴: "상위 지정…", "그룹으로…", "위로", "아래로", "뿌리로". 드래그가 프레임 안에서 기대대로 되지 않을 때의 받침이기도 합니다.

### 7.3 그룹

- [그룹 +] → 이름을 적어 만듭니다(1~40자, 50개까지).
- 그룹 머리의 메뉴: 이름 변경, 삭제, 접기.
- 그룹을 지우면 그 안의 봇은 "그룹 없음"으로 갑니다. 봇은 지워지지 않습니다.

### 7.4 초기화와 되돌리기

- [자동 추론으로 초기화] → 확인을 거쳐 `mode: auto`로 돌립니다. 그룹도 지워집니다.
- 초기화 직후에는 [되돌리기]가 한 번 보입니다.
- 편집 하나하나의 되돌리기는 패널이 최근 20개를 기억해 반대 명령을 보냅니다(패널을 닫으면 사라짐).

### 7.5 편집 요청의 처리

1. 패널이 `layout.apply { baseRev, op }`를 보냅니다.
2. worker가 검사합니다: id가 UUID이고 지금 아는 봇·그룹인지, 순환이 생기지 않는지, 이름 길이, 그룹 수.
3. `baseRev`가 지금 `rev`와 다르면 `conflict`로 거절합니다. 패널은 최신 레이아웃을 받아 다시 그립니다.
4. 통과하면 `applyEdit`로 새 레이아웃을 만들고 `rev`를 올려 저장합니다(1초 모아서 한 번).
5. `layout.changed { rev }`를 모든 열린 패널에 알립니다.

패널은 요청을 보내자마자 화면을 먼저 바꾸고, 거절되면 되돌립니다.

## 8. 폴링과 부하

### 8.1 원칙

- CLI는 **한 번에 하나씩** 실행합니다. 동시에 여러 개를 띄우지 않습니다.
- 모든 데이터 읽기는 공유 버킷의 토큰을 쓰고, Reader를 시작하기 전에 8.2의 60초 창 상한도 확인합니다. 상태바를 눌러 자기 패널을 여는 화면 이동 2개(12.1)만 예외입니다.
- 봇이 늘면 호출 수가 느는 것이 아니라 **한 바퀴 도는 시간이 늘어납니다.**
- 급한 것(결정 대기가 있을 만한 봇)을 먼저 읽습니다.

### 8.2 단계

| 단계 | 조건 | 한 바퀴 | 한 바퀴의 호출 | 버킷 |
|---|---|---|---|---|
| **보임** | 패널이 열려 있고 보임 | 20초(설정) | 6회까지 | 분당 20개 채움, 12개까지 모음 |
| **안 보임** | 어느 패널에서도 45초 넘게 하트비트(`presence.report`)가 없음: 패널이 닫혔거나 그려지지 않는 때(8.5) | 60초(설정) | 6회까지 | 분당 6개 채움, 6개까지 모음 |
| **끔** | `backgroundSeconds = 0`이고 패널이 안 보임, 또는 `demoData` | — | 0 | — |

**분당 호출 상한 (봇 수와 무관)**

| | 계속 이어질 때 | 어느 60초를 잡아도 |
|---|---|---|
| 보임 | 20회 이하 | 32회 이하(모아 둔 12 + 채워진 20) |
| 안 보임 | 6회 이하 | 12회 이하 |

한 시간 합계는 분당 채움×60 + 모음까지입니다(보임 1,212회, 안 보임 366회). 버킷이 처음에 가득 차 있어 시작하자마자 보드를 채우기 때문입니다.

단계가 바뀌어도 보고만으로는 진행 중인 바퀴의 속도가 바뀌지 않습니다. 그 뒤 처음 시작하는 읽기 묶음(정규 바퀴 또는 급히 읽기)부터 버킷이 새 단계로 바뀌고(채움 속도를 바꾸고, 남은 토큰은 새 단계의 모음까지 깎음), 버킷은 하나이므로 그때부터는 진행 중인 바퀴의 남은 읽기도 같은 버킷을 씁니다. 어느 60초의 상한은 그 창의 각 호출이 토큰을 가져갈 때 버킷이 어느 단계였는지로 정합니다. 모든 호출이 안 보임 단계 버킷에서 가져갔으면 12회, 하나라도 보임 단계 버킷에서 가져갔으면 32회입니다.

이 상한은 버킷과 따로 둔 60초 창 제한기가 지킵니다. Reader를 부르기 직전에, 지금 버킷 단계의 토큰으로 시작하려는 호출은 직전 60초 동안 시작한 호출(단계 무관)이 그 단계 상한보다 하나 적을 때까지(보임 31, 안 보임 11 이하) 기다립니다.

비교: 4초 고정 폴링 방식은 봇 6개에서 분당 135~210회였습니다. 이 설계는 보일 때 그 1/7~1/10, 안 보일 때 1/22~1/35입니다. 호출 한 번이 0.4~0.5초 걸린다고 보면(확인한 값), 보일 때 분당 9~10초, 안 보일 때 분당 3초 안팎 동안 `orca` 프로세스 하나가 돕니다.

### 8.3 한 바퀴에 읽는 것

보일 때 한 바퀴(6회)의 배분입니다.

| 칸 | 수 | 읽는 것 |
|---|---|---|
| 메일 | 1 | `orchestration inbox` — 매 바퀴. 새 메일이 어느 봇 것인지가 "급한 봇"의 신호가 됨 |
| 항목 | 3 | 봇별 `bot item list` — 급한 봇 2개까지 + 나머지 봇을 돌아가며 1개 이상 |
| 넓은 칸 | 2 | `bot list`(60초마다), `worktree ps`(60초마다 또는 이벤트가 왔을 때), `orchestration worker-list`(60초마다), 그리고 돌아가며 `automations list`·봇별 `bot work list`·봇별 `bot chats` |

- **급한 봇**: 결정 대기나 In progress 항목이 있거나, 최근 10분 안에 메일이 오갔거나, 일하는 에이전트가 있는 봇.
- **돌아가며 칸**: 급한 칸 2개(지금 읽을 수 있는 급한 봇) 뒤의 항목 칸은 가장 오래 안 읽힌 급하지 않은 봇이 남은 급한 봇 중 가장 오래 안 읽힌 봇보다 더 오래 안 읽혔을 때만 그 봇에게, 아니면 급한 봇에게 줍니다(한 번도 안 읽힌 봇이 가장 오래됨, 같으면 급한 봇).
- **앞당겨 읽기**: `bot list`의 채팅 수가 바뀐 봇은 `bot chats`를, 풀리지 않는 주소가 나온 경우에는 채팅 목록을 넓은 칸에서 먼저 읽습니다.
- **이벤트**: `agent.status.changed`, `workspace.created/removed`가 오면 `worktree ps`를 다음 바퀴의 넓은 칸 맨 앞에 넣습니다. 이벤트가 몰려도 한 번으로 합칩니다.

안 보일 때 한 바퀴(6회): 메일 1 + 항목 3(급한 봇 먼저) + 넓은 칸 2. 목적은 상태바 뱃지를 대략 맞게 유지하는 것입니다. 넓은 칸 2개는 60초마다 읽는 세 가지(`bot list`·`worktree ps`·`orchestration worker-list`)가 차지하므로, 돌아가며 읽는 넓은 칸 자료(`automations list`·봇별 `bot work list`·봇별 `bot chats`)는 보일 때만 돕니다.

**새로 고쳐지는 주기** (보일 때, 20초 바퀴)

| 무엇 | 봇 7개 | 봇 20개 | 봇 50개 |
|---|---|---|---|
| 메일(흐름) | 20초 | 20초 | 20초 |
| 급한 봇의 항목(급한 봇 2개 이하) | 20초 | 20초 | 20초 |
| 그 밖의 봇 항목 한 바퀴 | 약 100초 | 약 6분 | 약 16분 |
| 봇 목록·에이전트 상태·작업자 | 60초 | 60초 | 60초 |
| 자동화·봇별 작업·봇별 채팅 한 바퀴 | 약 5분 | 약 14분 | 약 34분 |

- 결정 대기는 보통 봇이 메일이나 에이전트 상태 변화와 함께 올리므로 급한 봇 경로로 20~40초 안에 잡힙니다. 그렇지 않은 경우의 최악은 위 "그 밖의 봇 항목 한 바퀴"입니다.
- 각 봇의 줄에 "항목을 읽은 지 N분"을 표시해 오래된 것을 숨기지 않습니다.

**한가할 때 늘리기**: 여섯 바퀴 연속으로 내용이 같고 이벤트도 없으면 보일 때의 간격을 1.5배씩 60초까지 늘립니다. 내용이 바뀌거나, 이벤트가 오거나, 새로고침(⟳)을 하거나, 패널이 안 보임에서 보임으로 바뀌면 원래대로 돌아옵니다.

### 8.4 수동 새로고침과 처음 열 때

- [⟳]을 누르면 "급히 읽기"를 한 번 합니다: 메일, 봇 목록, 에이전트 상태, 그리고 봇 항목을 급한 것부터 버킷에 남은 토큰만큼(최대 12회).
- 남은 봇은 평소 순서로 이어 읽고, 패널은 "읽는 중 9/20"처럼 진행을 보여 줍니다. `refresh.progress`의 `total`은 새로고침을 시작할 때의 3(메일, 봇 목록, 에이전트 상태) + 아는 봇 수(봇별 항목)이고, `done`은 그 뒤 그중 읽은(성공이든 실패든) 것의 수입니다. 정규 바퀴가 읽은 것도 셉니다. 새로고침 도중 봇 목록에서 빠진 봇은 남은 대상과 `total`에서 빼고 진행 알림을 보냅니다.
- 30초 안에 다시 누르면 새로 읽지 않고 "방금 읽었습니다"라고 알려 줍니다.
- 패널을 처음 열 때도 같은 방식입니다. worker가 이미 가진 스냅숏이 있으면 그것부터 바로 보여 줍니다.
- 갱신 시각은 "12초 전"처럼 보여 주고, 누르면 자료별로 언제 읽었는지 펼칩니다.
- "지난 대화 보기"(`bot item show`)는 사용자가 누를 때만, 같은 버킷에서 토큰 하나를 써서 부릅니다.

### 8.5 패널 열림·보임 감지

패널 열림·닫힘을 알려 주는 이벤트가 Orca에 없습니다. 실측([ADR 0001](adr/0001-panel-facts.md) F3~F7)에서 사이드바 접기·창 숨기기·다른 탭·패널 닫기를 하는 동안 worker에 전달된 플러그인 로그 120줄(패널 줄 100)에 `visibilitychange`·`pagehide`·`resize`는 0건이었고, 찍힌 `visibilityState`는 모두 `visible`이었습니다. 패널을 닫아도 걸어 둔 요청의 `signal`은 끊기지 않았습니다(측정). 그동안 패널 문서가 7번 새로 시작했지만, 어느 조작이 문서를 새로 띄웠는지, 가려진 문서가 사라지는지는 로그로 가르지 못했습니다(ADR "이 측정의 한계"). 그래서 패널이 보내는 소식(하트비트)으로 판단합니다.

1. **하트비트**: 패널은 화면에 그려지는 동안(`requestAnimationFrame`이 도는 동안) 뜰 때와 15초마다 `presence.report`를 보냅니다. 포인터·키 입력은 보지 않습니다.
2. **보임**: 최근 45초 안에 보고한 패널이 하나라도 있으면 "보임"입니다. 입력이 없어도 보임을 유지합니다. 수신한 `visibilityState` 19건은 모두 `visible`이었으므로 이 값으로는 판단하지 않습니다. 가려져 그려지지 않는 패널은 `requestAnimationFrame`이 멈춰 보고도 멈춘다고 봅니다(추론, 실제 Orca에서 확인할 것).
3. **만료**: 45초 넘게 보고가 없는 패널은 만료됩니다. 패널마다 따로 만료되고, 남은 패널이 없으면 "안 보임"입니다. 상태바가 패널이 보이는 중인지 판단할 때(3.5)도 같은 기준(최근 45초 안의 보고)을 씁니다.

- 패널이 여러 개면 하나라도 보이면 "보임"입니다.
- 유휴 정리: 마지막 요청이 끝나고 약 6분 뒤 Orca가 worker를 정리하는 것을 확인용 플러그인(상태바 없음)에서 한 번 관찰했습니다(ADR 0001 F7 관련 관찰). 상태바가 있는 제품 worker의 상주(4.3)는 실제 부하 측정(#21)에서 확인합니다. worker가 다시 뜨면 8.6대로 채웁니다.

### 8.6 worker가 다시 시작될 때

- 개발 중 파일 저장, Orca 재시작, 유휴 정리 뒤에는 메모리의 스냅숏이 사라집니다.
- 다시 시작하면 "급히 읽기" 한 번으로 채웁니다. 저장된 것은 레이아웃·관계 근거·알림 키뿐이라 화면 배치는 바로 복원됩니다.

## 9. 패널 ↔ worker 약속

한도: 요청 입력 64 KiB, 응답 1 MiB, 알림(post) 한 건 256 KiB·10초에 200건, 요청 시간 제한 기본 30초·최대 120초. `undefined`가 섞인 값은 Orca가 거절하므로 양쪽 모두 JSON으로 한 번 바꿔 보냅니다.

**요청 (패널 → worker)**

| 이름 | 입력 | 응답 |
|---|---|---|
| `presence.report` | `{ panelId: string }` (패널이 그려지는 동안 뜰 때와 15초마다. `panelId`는 패널 문서가 시작할 때 정한 임의 값, `[A-Za-z0-9_-]` 1~64자) | `{ tier: 'visible' \| 'hidden' \| 'off' }` |
| `snapshot.get` | `{ haveRev?: number }` | `{ rev, snapshot }` 또는 `{ rev, unchanged: true }` |
| `refresh.now` | — | `{ started: boolean, retryAfterMs?: number }` |
| `layout.get` | — | `Layout`과 선택 필드 `saveState?: { worker: string, seq: number, rev: number, failed: boolean }` |
| `layout.apply` | `{ baseRev, op }` | `{ layout }` (실패: `conflict`, `invalid_params`) |
| `avatar.get` | `{ keys: string[] }` (8개까지) | `{ avatars: Record<string, string \| null> }` (data URI) |
| `item.history` | `{ botId, number }` | `{ events: HistoryEvent[], more: boolean, questionEventId?: string, questionText?: string, questionTruncated?: boolean }` |
| `navigate` | `{ target }` | `{ how: 'terminal' \| 'workspace' \| 'none' }` |

**알림 (worker → 패널)**

| 이름 | 내용 |
|---|---|
| `snapshot.changed` | `{ rev }` — 패널이 `snapshot.get`으로 받아 감 |
| `layout.changed` | 배치가 바뀌면 `{ rev }`, 저장을 시도한 뒤에는 `{ rev, saveFailed?: 0 \| 1, saveSeq?: number, saveWorker?: string }` |
| `refresh.progress` | `{ done, total }` — 새로고침 진행(8.4) |

- `saveState`는 마지막 저장이 어떻게 끝났는지입니다. `failed`는 실패했는지, `rev`는 저장하려던 배치의 rev, `seq`는 나중 저장일수록 큰 수(아직 저장한 적이 없으면 0), `worker`는 답한 worker가 시작할 때 정한 임의 id입니다. `layout.changed`의 `saveFailed`(1이면 실패)·`saveSeq`·`saveWorker`도 같은 값이고, 저장하지 않고 배치만 바뀐 알림에는 없습니다. `seq`는 같은 worker 안에서만 비교합니다.
- `item.history`의 `questionText`는 그 항목의 가장 새 질문 전문(4000자까지)이고 `questionEventId`는 그 질문의 이벤트 id입니다(`Item.question.eventId`와 같은 값, 스냅숏보다 새 질문일 수 있음). `questionTruncated`는 4000자에서 잘렸을 때만 있고 참입니다. 항목에 질문이 없으면 셋 다 없고, 그대로 보낼 수 없는 이벤트 id(경로가 섞였거나 256바이트 초과)는 뺍니다.
- 스냅숏을 알림에 싣지 않는 이유는 알림 한도(256 KiB)가 응답 한도(1 MiB)보다 작기 때문입니다.
- `navigate`의 `target`은 `{ kind: 'bot', botId }`, `{ kind: 'agent', key }` 둘뿐입니다. 패널은 경로나 터미널 id를 보내지 않습니다. worker가 자기가 가진 자료에서 찾습니다.
- 입력은 worker가 모두 다시 검사합니다(타입, 길이, UUID 모양, 아는 id인지). 요청마다 받는 키 밖의 키(`__proto__`·`constructor`·`prototype` 포함), 틀린 타입, 길이 초과, 64 KiB를 넘는 입력은 `invalid_params`로 거절하고 아무것도 바꾸지 않습니다. `snapshot.get`은 `{ haveRev?: 0 이상 정수 }`만, `refresh.now`와 `layout.get`은 입력 없음이나 빈 객체만 받습니다.
- worker는 시작할 때부터 스냅숏을 하나 가집니다(아직 읽은 것이 없으면 빈 스냅숏, rev 1). `snapshot.changed`는 rev가 바뀔 때만 보냅니다.

## 10. 이동

Orca 플러그인 API로 할 수 있는 이동은 **작업공간 열기**와 **터미널 포커스**까지입니다. 특정 봇 채팅이나 특정 항목을 여는 호출은 없습니다.

| 누르는 것 | 동작 |
|---|---|
| 봇 노드, 결정 카드, 흐름의 봇 이름 | 봇의 홈 작업공간을 엶(`workspace.open`) |
| 에이전트·작업자 줄 | 터미널이 있으면 그 터미널에 포커스(`terminal.focus`), 없거나 실패하면 그 작업공간을 엶 |

- 항목의 링크(PR·URL 등)는 패널에 보이지 않고 열지도 않습니다. `shell.openExternal`을 부르지 않습니다. 링크는 작업자 없는 In progress(6.5)와 연결 항목(6.6)을 판정하는 데만 씁니다.
- 홈 작업공간은 `workspace.list`에서 봇 홈 경로와 같은 것을 찾습니다. 경로 비교는 운영체제에 맞게 정규화해서 합니다(Windows는 대소문자 무시, 구분자 통일).
- 홈 작업공간은 경로가 완전히 같은 것만 씁니다. 같은 경로가 없거나 여럿이면 이동 버튼을 비활성으로 둡니다.
- id로 맞추지 않습니다. 경로로 맞춘 32개 작업공간에서 `worktree ps`의 `worktreeId`(`<uuid>::<경로>`)는 `workspace.list`의 `id`와 폴더 6개 중 6개, Git worktree 26개 중 0개(`identity:wt2:local:<uuid>`)가 같았습니다. 같은 `worktree ps` 줄의 `address.worktree`는 Git worktree 26개 중 26개, 폴더 6개 중 5개가 같았습니다(ADR 0001 F13). 어느 키도 모든 작업공간에서 맞지 않으므로 경로로 찾고, `workspace.open`에는 `workspace.list`의 `id`를 넘깁니다.
- 찾지 못하면 이동 버튼을 흐리게 하고 이유를 알려 줍니다.
- **항목으로 바로 갈 수 없는 한계의 보완**: 결정 카드에 항목 번호와 채팅 이름을 눈에 띄게 적고, [항목 번호 복사]를 둡니다. 이동한 뒤 Orca에서 그 번호를 찾으면 됩니다. 복사는 누를 때 `document.execCommand('copy')`로 합니다. 패널 프레임에서 `navigator.clipboard.writeText`는 거절됩니다(ADR 0001 F14).

## 11. 오류 처리

| 상황 | worker의 동작 | 화면 |
|---|---|---|
| `orca` 실행 파일을 못 찾음 | 5분까지 늘어나는 간격으로 다시 찾음 | 머리줄: "Orca CLI를 찾지 못했습니다" + 설정 안내. 상태바 경고색 |
| CLI가 `runtime_unavailable` | 같은 방식으로 물러섬 | 머리줄: "Orca에 연결하지 못했습니다" + (Windows) 데이터 폴더 설정 안내 |
| 한 자료만 실패(예: 메일) | 그 자료만 20초 → 40초 → … → 5분으로 물러섬. 나머지는 계속 | 예상 주기의 두 배가 지나면 머리줄에 "메일을 3분째 못 읽음". 그 전에는 조용함 |
| 시간 초과(10초) | 프로세스를 끝내고 실패로 셈 | 위와 같음 |
| 출력이 JSON이 아니거나 모양이 다름 | 그 자료를 실패로 셈. 모르는 필드는 버리고 꼭 필요한 필드가 없을 때만 실패 | 위와 같음 |
| 출력이 16 MiB를 넘음 | 실패로 셈 | 위와 같음 |
| 설정을 읽지 못함 | 한 번도 읽지 못했으면 아무것도 읽지 않고 5초 → 10초 → … → 60초 간격과 설정 변경 때 다시 물음. 읽은 뒤의 실패는 쓰던 설정을 유지 | 빈 보드 |
| 데모 자료를 읽지 못함 | 실제 자료를 다시 보이지 않고 빈 스냅숏을 유지. 새로고침이나 다음 설정 변경 때 다시 읽음 | 빈 보드 |
| 저장 실패(한도, 파일 손상) | 메모리의 값으로 계속 동작, 다음 변경 때 다시 시도 | 머리줄: "배치를 저장하지 못했습니다" |
| 이동 실패 | 터미널 → 작업공간 순으로 시도 | 짧은 안내("이동할 곳을 찾지 못했습니다") |
| 패널이 worker에 닿지 못함 | — | 패널이 스스로 "연결을 기다리는 중"을 보이고 5초 → 30초 간격으로 다시 시도 |
| 호스트 API가 없는 Orca | `host.has()`로 먼저 확인하고 그 기능만 끔 | 해당 버튼을 숨김 |

- 실패한 자료의 **마지막 성공 값은 계속 보여 주되** 언제 읽은 것인지 표시합니다. 전체가 "정상"으로 보이면서 일부만 오래된 상태를 만들지 않습니다.
- 로그(`orca plugin logs`)에는 오류 코드와 160자까지의 메시지만 남깁니다. 메일·항목의 글과 로컬 경로는 남기지 않습니다(경로는 `~`로 가림).
- worker가 꺼질 때(`deactivate`) 실행 중인 CLI(시간 제한 10초)와 관계 갱신이 끝나기를 기다리고 읽기를 멈춰 타이머를 모두 정리한 뒤, 레이아웃과 관계 근거를 마지막으로 저장하고 처리기·구독을 해제합니다.

## 12. 보안

### 12.1 읽기 전용 보장

- 프로세스를 띄우는 곳은 `OrcaReader` 한 군데입니다. `execFile`에 **절대 경로와 인자 배열**을 주고 shell을 쓰지 않습니다.
- 명령은 `allowlist.ts`에 모양째로 적혀 있습니다. 여기 없는 모양은 실행 전에 거절합니다.

**데이터 읽기 (9개)**

```
bot list --json
bot item list --bot <UUID> [--status <고정값>] [--limit <1-100>] [--cursor <검사한 값>] --json
bot item show <1-9자리 숫자> --json                       # 사용자가 "지난 대화 보기"를 누를 때만
bot work list --bot <UUID> --json
bot chats --bot <UUID> --json
worktree ps --limit <1-500> --json
automations list --json
orchestration inbox --limit <1-100> --full --json
orchestration worker-list [--limit <1-100>] --json
```

**화면 이동 (2개)** — 상태바를 눌러 자기 패널을 여는 데만 씁니다. 봇·작업 데이터를 건드리지 않습니다.

```
plugin list --json
plugin open <이 플러그인의 키> --panel board --json
```

- 밖에서 온 값이 인자에 들어가는 곳은 봇 id(UUID 정규식), 항목 번호(숫자), 페이지 커서(`^[0-9A-Za-z:_-]{1,400}$`), 플러그인 키(`^[a-z0-9][a-z0-9._-]{0,80}\.bot-board$`)뿐입니다. 봇 이름, 메일 내용, 경로는 인자에 들어가지 않습니다.
- **`orchestration check`와 모든 쓰기 명령은 코드에 없습니다.** 테스트가 이를 지킵니다(15).
- 호스트 API도 목록으로 묶습니다: `workspace.list`, `workspace.open`, `terminal.focus`, `commands.run`(`sidebar.right.toggle`만), `statusBar.update`, `notifications.show`, 저장소·설정 호출. `terminal.sendText`, `agent.launch`, `workspace.rename`, `project.setHidden`, `automation.*` 같은 호출은 권한도 없고 코드에도 없습니다.

### 12.2 실행 파일과 환경

- 실행 파일 후보(절대 경로로 확정한 뒤 실행):
  1. 설정 `orcaCli`(있을 때만)
  2. 지금 도는 Orca 앱 옆의 CLI: `dirname(process.execPath)/resources/bin/orca[.exe]`
  3. 운영체제별 기본 설치 위치(Windows `%LOCALAPPDATA%\Programs\orca\resources\bin\orca.exe`, macOS `/Applications/Orca.app/Contents/Resources/bin/orca`)
  4. PATH의 폴더를 직접 차례로 보며 찾은 첫 `orca.exe`(Windows) / `orca`
- 파일 이름이 `orca.exe`(Windows) 또는 `orca`가 아니면 거절합니다. `.cmd`·`.bat`는 쓰지 않습니다(shell 없이는 실행되지 않고, shell을 쓰면 인자가 다시 해석됩니다).
- 상대 경로로 실행하지 않습니다. 현재 폴더에 놓인 같은 이름의 파일이 먼저 실행되는 것을 막기 위해서입니다.
- 자식 프로세스 환경:
  - worker가 받은 환경에서 시작합니다(Orca가 이미 토큰류를 걸러서 줍니다).
  - Windows에서 없을 때만 `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`를 홈 폴더 기준으로 채웁니다. Orca 버전에 따라 worker에 `APPDATA`가 넘어오지 않아 CLI가 `runtime_unavailable`로 실패하기 때문입니다. `orcaDataDir` 설정이 있으면 그 값을 `APPDATA`로 씁니다.
  - `ORCA_USER_DATA_PATH`가 있으면 그대로 둡니다.
  - `ELECTRON_RUN_AS_NODE`, `ORCA_ENVIRONMENT`, `ORCA_PAIRING_CODE`는 지웁니다. 터미널에서 CLI를 쓸 때와 같은 조건으로 맞추고, 다른 서버를 읽지 않게 하기 위해서입니다.
- 실행 옵션: 시간 제한 10초, 출력 16 MiB까지, `windowsHide: true`, 작업 폴더는 홈 폴더.

### 12.3 패널 (XSS)

- 패널은 **`textContent`와 `createElement`로만** 화면을 만듭니다. `innerHTML`, `insertAdjacentHTML`, `outerHTML`, `document.write`, `eval`, `new Function`을 쓰지 않습니다. 테스트가 소스에서 이 글자들을 찾으면 실패합니다.
- 밖에서 온 글(봇 이름, 제목, 질문, 메일)은 모두 글자로만 들어갑니다. 마크다운을 HTML로 바꾸지 않습니다.
- 속성에 넣는 값은 worker가 만든 id와 고정 문자열뿐입니다.
- 이미지는 `data:image/(png|svg+xml);base64,…` 모양만 `<img>`에 넣습니다. 그 밖의 URL은 넣지 않습니다.
- 프레임은 Orca가 네트워크를 막아 둔 격리 프레임입니다. 플러그인 폴더, `data:`, `blob:` 밖의 자원은 받아지지 않습니다.
- 외부 링크를 열지 않습니다. `shell.openExternal`은 호스트 호출 허용 목록(12.1)에 없습니다.

**아바타**

| 종류 | 읽는 곳 | 검사 |
|---|---|---|
| 마스코트(`mascot:<ID>`) | Orca 설치본의 마스코트 SVG. 플러그인은 그림을 싣지 않음 | ID가 `^[A-Z][0-9]$`, 파일 이름이 `^<ID>-[A-Za-z0-9_-]{8}\.svg$`, 일반 파일, 64 KB 이하, `<svg`로 시작, 금지 요소 없음 |
| 업로드(`upload:<버전>`) | 봇 홈 폴더의 `avatar.png` | 일반 파일(링크 아님), 2 MB 이하, PNG 서명 확인, 실제 경로가 봇 폴더 안 |
| 이모지 / 없음 | — | 글자로 표시(이름 첫 글자) |

- SVG 금지 요소: `<script`, `on…=` 처리기, `javascript:`, `<foreignObject`, 바깥을 가리키는 `href`·`xlink:href`, `@import`, 바깥을 가리키는 `url(…)`. 하나라도 있으면 그 그림을 쓰지 않고 글자로 대신합니다.
- SVG는 `<img>`의 data URI로만 보여 줍니다. 이 방식에서는 스크립트가 돌지 않고 외부 자원도 받아지지 않지만, 위 검사를 한 겹 더 둡니다.
- 경로는 `path.join`으로 만들고 `path.relative`로 폴더 안인지 확인합니다. 문자열을 이어 붙여 비교하지 않습니다.
- 그림은 스냅숏과 따로 `avatar.get`으로 필요한 것만 받고 패널이 기억해 둡니다.

### 12.4 개인정보와 데모 데이터

- 메일 전문은 worker 메모리에서 다음 읽기까지만 있고, 패널에는 제목과 첫 줄만 갑니다. 저장하지 않습니다.
- 상태바 툴팁과 알림에는 기본적으로 숫자만 넣습니다.
- **데모 데이터**(`demo/fixtures`)는 스크립트로 만든 가짜입니다. 이름은 `hub`, `bot-a`, `worker-1` 같은 것만 쓰고, 시각은 고정 기준에서 계산합니다.
- 테스트가 데모 데이터와 문서·README에서 다음을 찾으면 실패합니다: 이메일 주소, 사용자 홈 폴더 아래 경로(Windows·macOS·Linux), 드라이브 문자로 시작하는 경로, 실제 UUID처럼 보이는 값(데모 UUID는 `00000000-0000-4000-8000-…` 꼴만 허용), 허용 목록 밖의 이름.
- 저장소에 넣지 않는 개인 금지어 목록(`.local/denylist.txt`, gitignore)이 있으면 같은 테스트가 그 낱말도 찾습니다. 공개 저장소에 실제 이름이 섞이는 것을 로컬에서 막는 용도입니다.

## 13. 알림

Orca는 봇이 답을 기다리기 시작할 때 스스로 알립니다. 같은 일을 또 알리지 않도록 이렇게 합니다.

- **기본은 끔**입니다. 평소의 알림 역할은 상태바 뱃지(`결정 2`)가 합니다.
- 켜면 **"오래 기다린 결정" 알림만** 보냅니다. 결정 대기가 생긴 순간에는 알리지 않고, `staleNeedsYouMinutes`가 지나도 답이 없을 때 한 번 알립니다. Orca의 알림과 시점도 뜻도 다릅니다.
- 같은 질문은 한 번만 알립니다. 키는 `"<항목 uid>:<질문 이벤트 id>"`이고 저장합니다. 질문이 바뀌면 새 키입니다.
- 여러 건이 한꺼번에 기준을 넘으면 한 번으로 묶습니다("결정 3건이 30분 넘게 기다리고 있습니다"). 알림은 10분에 한 번까지입니다.
- 알림 글에는 봇 이름과 건수만 넣습니다. 질문 내용은 넣지 않습니다(운영체제 알림 기록에 남기 때문).
- 처음 켰을 때 이미 기준을 넘은 것들은 한 번에 묶어 알리고 키를 적어 둡니다.

## 14. 언어, 테마, 접근성

**언어**

- 문자열은 `shared/i18n/ko.ts`, `en.ts`의 표에 있습니다. 화면 코드에는 글자를 직접 쓰지 않습니다.
- `t(key, params)` 하나로 씁니다. 두 표의 키가 같은지 테스트로 확인합니다.
- 기본은 한국어, 설정으로 영어나 "Orca 언어 따름"을 고릅니다.
- 날짜·상대 시간은 `Intl`로 그 언어에 맞게 만듭니다.
- 매니페스트의 글(패널 제목, 명령 이름, 설정 제목)은 하나만 적을 수 있어 영어로 둡니다.

**테마**

- 색은 Orca가 프레임에 주는 `--orca-*` 변수만 씁니다. 색 값을 직접 적지 않습니다.
- 상태 색(강조, 경고, 위험, 성공)도 Orca 변수에서 가져오고, 색만으로 구분하지 않도록 아이콘·글자를 함께 둡니다.
- 테마가 바뀌면 Orca가 변수와 `<html>`의 `light`/`dark` 클래스를 바꿔 줍니다. 다시 불러오지 않습니다.

**움직임**

- `@media (prefers-reduced-motion: reduce)`에서 모든 전환·애니메이션을 끕니다. 설정 `animations: off`도 같은 효과입니다.
- 움직임은 놓을 자리 표시, 펼치기, 새로고침 표시뿐입니다. 계속 도는 애니메이션은 두지 않습니다.

**접근성**

- 드래그로 하는 모든 편집은 메뉴와 키보드로도 됩니다(7.2).
- 탭·목록·트리에 맞는 역할(role)과 이름을 붙이고, 포커스가 보이게 합니다.
- 숫자 뱃지에는 읽을 수 있는 이름을 붙입니다("결정 대기 2건").

## 15. 테스트 전략

세 갈래로 돌립니다. 모두 네트워크와 실제 Orca 없이 돕니다.

```
node --test test/*.spec.ts     # 순수 모듈과 지킴이 테스트
orca plugin validate .         # 매니페스트
orca plugin test .             # worker (가짜 호스트 위에서)
```

| 대상 | 방법 | 확인하는 것 |
|---|---|---|
| OrcaReader | 가짜 실행기 | 허용목록 밖의 모양은 실행되지 않음, 인자 배열이 정확함, shell 옵션이 없음, 시간 초과·JSON 오류·큰 출력의 분류 |
| 실행 파일 찾기 | 가짜 파일 시스템 | Windows·macOS·Linux 후보 순서, `.cmd` 거절, 상대 경로 거절 |
| 자식 환경 | 입력 환경 여러 벌 | `APPDATA` 등이 없을 때만 채워짐, 지워야 할 변수가 지워짐 |
| **쓰기 명령 지킴이** | 소스 전체 검색 | `src/`에 `item add`, `item set`, `item comment`, `item done`, `item cancel`, `orchestration send`, `reply`, `check`, `worker-start`, `worker-stop`, `dispatch`, `task-create`, `gate-`, `automations create/edit/remove`, `terminal send` 같은 글자가 없음. `exec(`, `spawn(`, `shell:` 도 `orca-reader.ts` 밖에 없음 |
| **호스트 호출 지킴이** | 소스 전체 검색 | `host.call('…')`의 이름이 허용 목록 안에만 있음 |
| SnapshotBuilder | 데모 데이터 | 정규화, 주소 풀기, 글 자르기, 모르는 필드·빠진 필드에서 죽지 않음, 크기 한도에서 줄이는 순서 |
| 관계 추론 | 구조별 데이터 다섯 벌 | 평면·허브·다단·메시·고립이 기대한 주 계층과 보조 관계선으로 나옴, 순환이 없음, 결과가 결정적임 |
| 근거 집계 | 가짜 시계 | 같은 메일을 두 번 세지 않음, 감쇠, 쌍 수 한도 |
| BoardLayout | 편집 명령 나열 | 순환 거절, 미배치 판정, 사라진 봇 처리, 자동 → 수동 전환 때 자리가 그대로임, 초기화와 되돌리기, 무작위 명령 1000개 뒤에도 불변 조건 유지 |
| 자동 배치 | 구조별 데이터 | 겹치지 않음, 폭을 넘지 않음, 봇 200개에서 시간 예산 안 |
| **Scheduler** | 가짜 시계와 가짜 Reader | 봇 1·7·50·200개에서 어느 60초를 잡아도 호출이 상한 이하, 급한 봇이 먼저 읽힘, 실패 시 물러섬, 단계 전환, 끔 단계에서 0회 |
| Presence | 가짜 시계 | 보고가 45초 넘게 끊긴 패널은 만료되고 남은 패널이 없으면 안 보임, 입력과 무관하게 최근 45초 안의 보고만으로 보임, 패널 여러 개가 각자 만료 |
| Avatars | 가짜 파일 | 금지 요소가 든 SVG 거절, 큰 파일·링크·폴더 밖 경로 거절, Windows 경로 |
| 패널 화면 로직 | DOM 없는 뷰 모델 함수 | 정렬, 거르기, 접기, 문자열 키 |
| **패널 지킴이** | 소스 전체 검색 | `innerHTML` 등 금지 글자가 없음 |
| 언어 표 | 키 비교 | 한국어·영어 표의 키가 같고 빈 값이 없음 |
| **익명성 지킴이** | 데모 데이터·문서 검색 | 12.4의 금지 모양이 없음 |
| worker 전체 | `orca plugin test`의 가짜 호스트 | 요청 처리기, 상태바 갱신, 저장, 편집 충돌, 잘못된 입력 거절 |

**실제 Orca에서 확인할 것** (구현하는 사람이 한 번씩, 자동화하지 않음)

- 개발 폴더로 불러와 패널이 뜨는지, 편집·이동이 되는지
- `orca plugin shot`으로 데모 데이터 화면을 라이트·다크로 찍어 보기
- 패널을 닫고·접고·창을 숨겼을 때 단계가 바뀌는지(로그로 확인)
- 실제 호출 수 세기: 10분 동안 `orca` 프로세스 시작 횟수가 상한 안인지

## 16. v1에서 빼거나 미루는 것

| 무엇 | 처리 | 이유 |
|---|---|---|
| 특정 항목·특정 채팅 바로 열기 | 불가 | Orca 플러그인 API와 CLI에 그런 호출이 없음. 번호 표시와 복사로 보완 |
| 보조 관계선을 손으로 추가·숨김 | v2 | v1 요구는 상하 연결·그룹·순서. 관계선 편집은 화면과 저장 형식이 더 필요함 |
| 그룹 안의 그룹 | v2 | 드래그 규칙이 복잡해짐. 한 단계 그룹으로 먼저 써 보고 판단 |
| 봇 노드 위치를 자유롭게 놓기(좌표 저장) | 하지 않음 | 폭이 바뀔 때마다 깨짐. 순서와 계층만 저장 |
| 마스코트 색·옷 입히기 | v2 | Orca 안쪽 그리기 규칙을 따라 해야 함. 원본 마스코트로 충분 |
| 사무실 지도 같은 장식 화면 | 하지 않음 | 정보가 늘지 않고 유지 비용이 큼 |
| 제목에서 우선순위·마감 읽기 | 하지 않음 | 특정 제목 규칙을 가정하는 것이라 범용성과 맞지 않음 |
| 외부 상태 파일 읽기(모델·컨텍스트 사용량) | 하지 않음 | 임의 파일 읽기 설정이 생김 |
| 호스트 API로 자동화 읽기(`automation.list`) | v2 | 권한이 하나 늘고, 마지막 실행 결과가 없어 CLI를 완전히 대신하지 못함 |
| Orca 내부 파일의 변경 시각으로 "바뀜"을 알아채기 | v2(실험) | 폴링을 더 줄일 수 있으나 내부 파일 구조에 기대게 됨. Windows에서 시각이 제때 바뀌는지 실측 필요 |
| 다른 컴퓨터(연결된 Orca 서버)의 봇 | v2 | 이 컴퓨터의 Orca만 읽음 |
| 넓은 패널용 층별 배치 | v1 권장, 미룰 수 있음 | 좁은 폭 트리만으로도 모든 구조를 표현함 |

## 17. 구현 전에 실제로 재 볼 것

문서로만 확인했거나 추론한 것들입니다. 첫 번째 이슈에서 최소한의 플러그인을 띄워 확인합니다. 결과에 따라 바뀌는 설계는 "다르면" 열에 적었습니다. 실측 결과와 근거는 [ADR 0001](adr/0001-panel-facts.md)에 있고, "결과" 열의 ID가 그 표의 줄입니다. 확인용 플러그인 `tools/probe/`를 불러와 다시 잴 수 있습니다.

| 확인할 것 | 기대 | 다르면 | 결과(ADR 0001) |
|---|---|---|---|
| HTML 패널에서 TypeScript 모듈이 빌드 없이 로드되고, 패널 폴더 밖(`../shared/`)의 모듈을 불러올 수 있는지 | 됨 | 공유 모듈을 패널 폴더 안으로 옮기거나, 패널 진입점을 `.ts`로 바꿈 | 같음(F1, F2) |
| 사이드바를 접거나 창을 숨겼을 때 패널의 `visibilitychange`가 오는지 | 옴 | 보임 판단을 "최근 30초 안에 포인터·키 입력이 있었는지"로 바꿈. 열림 판단(걸어 둔 요청)은 그대로(이 부분은 다음 줄 F7 결과로 무효: 열림도 소식으로 판단) | 다름(F3~F6): 수신 0건, 상태는 모두 `visible`(측정). 그동안 패널 문서가 7번 새로 시작했으나 조작별 원인은 가르지 못함. 4.1·8.2·8.5·9·15 고침 |
| 패널을 닫았을 때 worker의 걸어 둔 요청 `signal`이 끊기는지 | 끊김 | 15초 소식 + 45초 받침만으로 판단 | 다름(F7): 끊기지 않음. 4.1·8.5·9·15 고침 |
| 프레임 안에서 포인터 이벤트 드래그와 포인터 캡처가 정상인지 | 정상 | 메뉴·키보드 편집을 기본으로 하고 드래그는 보조로 | 같음(F8) |
| worker의 `process.execPath`가 Orca 앱 실행 파일인지 | 맞음 | 실행 파일 후보 2번을 빼고 3·4번으로 | 같음(F9, worker 안에서 잼) |
| `workspace.list`의 id와 `worktree ps`의 id가 같은지 | 모름 | 경로로 맞춤(기본 설계가 이미 경로 기준) | 다름(F13): 비교 필드에 따라 다름. `worktreeId`↔`id`는 폴더 6/6 같음·Git worktree 0/26, `address.worktree`↔`id`는 Git worktree 26/26·폴더 5/6 같음. 어느 쪽도 전부 맞지 않아 경로로 맞춤. 10 고침 |
| 봇 홈 작업공간이 `workspace.list`에 나오고 `workspace.open`으로 열리는지 | 됨 | 봇 이동을 "봇 아래의 아무 작업공간 열기"로 바꾸거나 버튼을 숨김 | 같음(F11, F12) |
| 프레임 안에서 `document.execCommand('copy')`가 되는지 | 됨(누를 때) | 번호를 선택 가능한 글자로만 보여 줌 | 같음(F14). 클립보드 API는 거절됨, 10에 적음 |
| 결정 대기 항목의 `question` 실제 값 | 코드에서 본 모양과 같음 | `guards.ts`의 해석을 맞춤 | 같음(F15). `links.kind`의 `url`은 다름(F16, 5.1 고침) |
| worker가 받은 환경 변수 이름 목록 | (목록을 적음) | 12.2절 자식 환경 규칙을 맞춤 | 같음(F10) |
