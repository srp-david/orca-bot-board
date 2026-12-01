# ADR 0001: 패널·worker·CLI 데이터 실측 결과

- 상태: 일부 확인(실제 패널이 필요한 항목은 다시 재야 함)
- 날짜: 2026-12-01
- 확인 환경: Windows 11, Orca 1.4.283, 호스트 API 1.10
- 관련: [설계서 17절](../design.md#17-구현-전에-실제로-재-볼-것), 이슈 #2

## 배경

설계서 17절은 문서로만 확인했거나 추론한 사실을 실제 Orca에서 재 보라고 합니다. 앞선 이슈(#1, #4)에서도 설계서와 실제가 다른 곳이 넘어왔습니다. 이 문서는 항목마다 기대, 결과, 근거 한 줄, 그리고 다를 때 고친 설계 절을 적습니다.

## 어떻게 쟀는가

- **CLI로 읽은 것**: `orca bot list`, `orca bot item list`, `orca bot item show`, `orca bot chats`, `orca worktree ps`(모두 읽기 전용 허용목록 명령)의 JSON 출력에서 **키와 타입만** 뽑았습니다. 값은 옮기지 않았습니다.
- **검증기로 확인한 것**: 루트 매니페스트를 복사해 한 곳만 바꾼 사본에 `orca plugin validate`를 돌렸습니다.
- **프로세스 목록으로 확인한 것**: 운영체제의 프로세스 표(실행 파일과 명령줄)에서 Orca의 플러그인 worker 프로세스를 찾았습니다.
- **실제 패널이 필요한 것**: 확인용 플러그인 [`tools/probe/`](../../tools/probe/README.md)를 만들었지만, 이번 측정 동안 사람이 이 플러그인을 Orca에 불러오지 않았습니다(불러오기와 승인은 사람이 합니다). 그래서 그 항목은 `확인 못 함`입니다. 같은 플러그인으로 다시 잴 수 있습니다.
- 근거 줄의 이름·경로·id는 `<path>`, `<uuid>`, `<name>`으로 바꿨습니다. 원본 출력은 저장소에 넣지 않았습니다.

## 결과

| ID | 항목 | 기대 | 결과 | 근거 | 고친 설계 절 |
|---|---|---|---|---|---|
| F1 | TypeScript 모듈 로드(빌드 없이) | 됨 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F2 | 패널 폴더 밖 모듈(../shared/) | 됨 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F3 | visibilitychange: 사이드바 접기 | 옴 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F4 | visibilitychange: 창 숨기기 | 옴 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F5 | visibilitychange: 다른 탭으로 바꾸기 | 옴 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F6 | visibilitychange: 패널 닫기 | 옴 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F7 | 걸어 둔 요청의 signal(패널 닫기) | 끊김 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F8 | 포인터 이벤트 드래그와 포인터 캡처 | 정상 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F9 | worker의 process.execPath | Orca 앱 실행 파일 | 같음 | `<path>\Orca.exe <path>\resources\app.asar.unpacked\out\main\plugin-host-entry.js` | — |
| F10 | worker가 받은 환경 변수 이름 목록 | (기대 없음, 목록을 적음) | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F11 | workspace.list에 봇 홈이 나옴 | 됨 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F12 | workspace.open으로 열림 | 됨 | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F13 | workspace.list id와 worktree ps id | 모름 | 확인 못 함(workspace.list를 부를 확인용 플러그인을 불러오지 않음) | `id shapes [ '<uuid>::<path>', 'folder:<uuid>' ]` | — |
| F14 | 프레임 안 복사(execCommand) | 됨(누를 때) | 확인 못 함(확인용 플러그인을 불러오지 않음) | `local.bot-board-probe: absent (4 plugins listed)` | — |
| F15 | 결정 대기 question 실제 값 | 코드에서 본 모양과 같음 | 같음 | `"question":{"eventId":"string","text":"string","gist":"string","decisions":[{"question":"string","replies":[{"label":"string","recommended":"boolean"}]}]}` | — |
| F16 | 항목 links의 kind 값 | `dispatch`, `pr`, `automation` | 다름 | `link kinds [ 'url', 'pr', 'automation', 'dispatch' ]` | 5.1 |
| X1 | 매니페스트 events 표기 | `{ "event": … }` | 다름 | `contributes.events[0].on: must be one of "workspace.created", …; contributes.events[0]: unknown key "event"` | 4.3 |
| X2 | backgroundSeconds 범위 표현 | 0, 60~600을 매니페스트로 표현 | 다름 | `contributes.settings[2]: unknown key "oneOf"` | 5.4 |
| X3 | 여러 개 고르기 질문(--multi)의 JSON 표현 | 질문 객체의 `multi: true` | 확인 못 함(관찰 데이터 없음) | `decision keys { question: 3, replies: 3 } reply keys { label: 9, recommended: 9 }` | — |
| X4 | 기다리는 중 항목의 status 값 | `waiting` | 같음 | `status {"from":"planned","to":"waiting","note":"string"}` | — |
| X5 | 기다리는 중 항목의 wait 모양 | `wait: { note }`(#4 추론) | 확인 못 함(관찰 데이터 없음) | `118 { 'done madeBy=null wait=null multi=-': 114, 'canceled madeBy=null wait=null multi=-': 4 }` | — |
| X6 | 다른 봇이 만든 항목의 madeBy 모양 | `madeBy: null`(#4 관찰) | 확인 못 함(관찰 데이터 없음) | `madeBy "null"` | — |

## 항목별 메모

- **F1~F8, F10~F12, F14**: 패널과 worker 안에서만 볼 수 있는 값입니다. `tools/probe/`의 패널은 인라인 스크립트(평범한 JavaScript)로 먼저 로그를 남기고 `main.ts`가 `../shared/outside.ts`를 불러오므로, `main.ts NOT loaded after 3s` 줄이 나오면 F1·F2가 `다름`입니다. 사이드바 접기·창 숨기기·다른 탭·패널 닫기는 사람이 손으로 해야 하고, 각 조작 뒤의 `visibilitychange`·`hb …`(10초마다)·`hold abort …` 줄로 판정합니다. 다시 재는 순서는 그 폴더의 README에 있습니다.
- **F9**: Orca 앱 프로세스가 띄운 플러그인 worker 프로세스(`plugin-host-entry.js`를 실행하는 프로세스)의 실행 파일이 Orca 앱 실행 파일(`Orca.exe`)이었습니다(측정). Node의 `process.execPath`는 그 프로세스의 실행 파일 경로이므로 worker 안의 값도 같다고 봅니다(추론: 확인용 worker 안에서 값을 직접 찍지는 못함). 같은 폴더 아래 `resources\bin\orca.exe`도 있었습니다(`Test-Path` → `True`). 그래서 12.2절의 실행 파일 후보 2번은 그대로 둡니다.
- **F13**: `worktree ps`의 `worktreeId`는 `<저장소 uuid>::<경로>`(Git worktree) 또는 `folder:<uuid>`(폴더) 꼴입니다(측정). `workspace.list`의 id와 같은지는 재지 못했습니다. 호스트 API 타입 설명은 이벤트의 `workspaceId`와 따로 `workspaceListId`("`workspace.list`가 주는 id")를 두므로 둘이 다를 수 있습니다(추측). 설계는 이미 경로로 맞추므로(10절) 결과와 상관없이 바꿀 것이 없습니다.
- **F11 관련 관찰**: `bot list`(`id, name, agent, paused, linked, specialty, chats{count, home}`)와 `bot chats`(`id, title, lastActivityAt, lastAsked, lastSaid, home, self, closed`)에는 봇 홈 **경로**가 없습니다(측정). 10절의 "`workspace.list`에서 봇 홈 경로와 같은 것을 찾음"은 경로를 어디서 얻는지가 아직 정해지지 않았습니다. 이동을 만드는 이슈에서 정해야 합니다.
- **F15**: 열린 항목 4건과 `bot item show` 1건에서 `question`은 `eventId, text, gist, decisions[{question, replies[{label, recommended}]}]`였습니다(측정). 5.1절의 정규화 모델과 키가 맞습니다. 선택지에 설명이 없을 때 `detail` 키는 아예 없고, 한 개 고르기 질문에는 `multi` 키가 없습니다. `guards.ts`는 `detail`이 없으면 비우고 `multi`가 없으면 `false`로 읽어야 합니다.
- **F16**: 실제 `links[].kind`에 `url`이 있습니다(측정). 5.1절의 `links.kind`에 `'url'`을 더했습니다. 데모와 `guards.ts`는 후속 이슈가 맞춥니다.
- **X1**: 검증기는 `events` 항목에서 `event` 키를 거절하고 `on`을 요구합니다(#1과 같은 결과, 이번에 다시 잼). 4.3절 예시를 `{ "on": … }`로 고쳤습니다.
- **X2**: 설정 항목의 `oneOf`, `anyOf`, `exclusiveMinimum`은 모두 `unknown key`로 거절됩니다(측정). 정수 `enum`은 거절되지 않지만 낱개 값만 늘어놓을 수 있어 60~600 범위를 나타낼 수 없습니다. 5.4절을 "설정 화면은 0~600을 받고 worker가 1~59를 처리(#7)"로 고쳤습니다.
- **X3**: 열린 항목 4건과 닫힌 항목 118건, 그리고 `bot item show`의 질문 이벤트(`ask: {context, questions[{prompt, options[{label}], recommended}]}`) 어디에도 여러 개 고르기 질문이 없었습니다. 한 개 고르기 질문의 `decisions[]`에는 `multi` 키가 없습니다(측정). 여러 개 고르기일 때 `multi: true`가 붙는지는 관찰하지 못했습니다.
- **X4**: 지금 기다리는 중인 항목은 없었지만, `bot item show`의 상태 이벤트에 `"to":"waiting"`과 `"note":"string"`이 있었습니다(측정). JSON의 상태 값은 밑줄 꼴(`needs_you`, `in_progress`, `waiting`)이고, CLI 인자 값(`--status needs-you`)과는 다릅니다.
- **X5**: 항목의 `wait`는 관찰한 122건 모두 `null`이었습니다. 기다리는 이유는 상태 이벤트의 `note`(문자열)로 남습니다. 항목에 붙는 `wait` 객체의 키는 관찰하지 못했습니다. 5.1절의 `wait: { text, at }`와 #4의 `wait: { note }` 가운데 어느 쪽인지는 기다리는 중 항목이 생겼을 때 다시 봅니다.
- **X6**: 관찰한 122건 모두 `madeBy: null`이었습니다. 다른 봇이 만든 항목이 없어 `null`이 아닐 때의 모양은 관찰하지 못했습니다.

## 결정

- `다름`인 F16·X1·X2는 설계서의 해당 절(5.1, 4.3, 5.4)을 이 브랜치에서 고쳤습니다. 17절 표에 결과 열을 더하고 이 문서를 가리키게 했습니다.
- `확인 못 함`인 항목은 설계를 바꾸지 않습니다. 17절 표의 "다르면" 열이 받침 설계이므로, 다시 잰 결과가 `다름`이면 그 열대로 고칩니다.
- `확인 못 함(확인용 플러그인을 불러오지 않음)` 항목은 사람이 `tools/probe/`를 불러온 뒤 다시 재야 합니다. 패널을 만드는 이슈(보임 감지·드래그·복사)를 시작하기 전에 재는 것이 좋습니다.
