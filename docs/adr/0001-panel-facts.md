# ADR 0001: 패널·worker·CLI 데이터 실측 결과

- 상태: 확인함(X3·X6은 관찰할 데이터가 생기면 다시 봄)
- 날짜: 2026-12-01
- 확인 환경: Windows 11, Orca 1.4.283(Electron 45.4.1, worker Node v24.22.3), 호스트 API 1.10
- 관련: [설계서 17절](../design.md#17-구현-전에-실제로-재-볼-것), 이슈 #2

## 배경

설계서 17절은 문서로만 확인했거나 추론한 사실을 실제 Orca에서 재 보라고 합니다. 앞선 이슈(#1, #4)에서도 설계서와 실제가 다른 곳이 넘어왔습니다. 이 문서는 항목마다 기대, 결과, 근거 한 줄, 그리고 다를 때 고친 설계 절을 적습니다.

## 어떻게 쟀는가

- **CLI로 읽은 것**: `orca bot list`, `orca bot item list --all`, `orca bot item show`, `orca bot chats`, `orca worktree ps`(모두 읽기 전용 허용목록 명령)의 JSON 출력에서 **키와 타입만** 뽑았습니다. 값은 옮기지 않았습니다.
- **검증기로 확인한 것**: 루트 매니페스트를 복사해 한 곳만 바꾼 사본에 `orca plugin validate`를 돌렸습니다.
- **실제 패널과 worker로 잰 것**: 사람이 확인용 플러그인 [`tools/probe/`](../../tools/probe/README.md)를 개발 폴더로 불러와 승인한 뒤, 패널을 열고 차례로 ① 오른쪽 사이드바 접기→펴기, ② Orca 창 최소화→복원, ③ 다른 탭으로 바꿨다가 돌아오기, ④ 드래그 상자를 패널 밖까지 끌기와 상자 안 짧은 드래그를 했습니다(약 01:32~01:34 UTC). 다시 연 패널에서 ⑤ 복사 단추 두 개를 누르고 ⑥ 패널을 닫았습니다(약 01:42:00~01:42:05 UTC). 판정은 `orca plugin logs local.bot-board-probe --json`의 줄을 세는 [`tools/probe/summarize-logs.mjs`](../../tools/probe/summarize-logs.mjs)의 출력으로 했고, F1~F10·F12·F14의 근거 줄은 그 출력에서 옮겼습니다. F11은 `bot list`와 `workspace.list`를 맞춰 본 출력, F13은 `worktree ps`와 `workspace.list`를 경로로 맞춰 다시 센 출력, X2는 검토 때 사본에 돌린 검증기 출력입니다. worker 값은 `orca plugin dev request … probe.env`·`probe.workspaces`로, `workspace.open`은 `probe.open`으로 봇 홈 작업공간 하나에 한 번 불렀습니다.
- 근거 줄의 이름·경로·id는 `<path>`, `<uuid>`, `<id>`, `<n>`으로 바꿨습니다. 원본 출력은 저장소에 넣지 않았습니다.
- 아래에서 **측정**은 로그·출력에서 센 값과 시각, **추론**은 그 값과 조작 순서를 이어 붙인 해석입니다.

### 이 측정의 한계

- **패널 로그 전달**: 패널의 줄은 패널이 `probe.log` 요청으로 worker에 보내 worker가 찍은 것입니다. 그 요청의 실패는 `.catch(() => {})`로 삼킵니다([`tools/probe/panel/index.html`](../../tools/probe/panel/index.html)). 그래서 로그에 줄이 없다는 것은 "worker에 전달된 줄이 없다"는 뜻이지, 프레임 안에서 이벤트가 일어나지 않았다는 증명이 아닙니다. 닫히거나 사라지는 문서가 마지막에 보낸 줄은 전달되지 못했을 수 있습니다.
- **조작 시각**: 사람의 조작은 ①~④를 한 구간(약 01:32~01:34 UTC), ⑤·⑥을 한 구간으로만 알려 받았고, 조작마다 로그에 표시를 남기지 않았습니다. 조작과 로그 줄의 대응은 모두 시각 순서에서 미룬 추론입니다.

## 결과

| ID | 항목 | 기대 | 결과 | 근거 | 고친 설계 절 |
|---|---|---|---|---|---|
| F1 | TypeScript 모듈 로드(빌드 없이) | 됨 | 같음 | `F1F2 boot=7 mainLoaded=7 notLoaded=0 windowError=0` | — |
| F2 | 패널 폴더 밖 모듈(../shared/) | 됨 | 같음 | `main.ts loaded outside={"from":"shared/outside.ts","typed":true}` | — |
| F3 | visibilitychange: 사이드바 접기 | 옴 | 다름 | `F3-F6 visibilitychange=0 pagehide=0 resize=0 visibilityStates={"visible/false":19}` | 4.1, 8.2, 8.5, 9, 15 |
| F4 | visibilitychange: 창 숨기기 | 옴 | 다름 | `F3-F6 boot=7 at 01:32:00, 01:33:18, 01:33:19, 01:33:22, 01:33:27, 01:33:52, 01:41:59` | 4.1, 8.2, 8.5, 9, 15 |
| F5 | visibilitychange: 다른 탭으로 바꾸기 | 옴 | 다름 | `F3-F6 frame5 boot=01:33:27 lastHeard=01:33:37 hb=1` | 4.1, 8.2, 8.5, 9, 15 |
| F6 | visibilitychange: 패널 닫기 | 옴 | 다름 | `F3-F6 frame7 boot=01:41:59 lastHeard=01:42:02 hb=0` | 4.1, 8.2, 8.5, 9, 15 |
| F7 | 걸어 둔 요청의 signal(패널 닫기) | 끊김 | 다름 | `F7 holdStart=7 holdAnswer=7 holdAbort=0 panelHoldResolved=0 panelHoldRejected=0` | 4.1, 8.5, 9, 15 |
| F8 | 포인터 이벤트 드래그와 포인터 캡처 | 정상 | 같음 | `pointerup moves=33 outsideBox=28 outsideFrame=27 releasedOutsideFrame=true` | — |
| F9 | worker의 process.execPath | Orca 앱 실행 파일 | 같음 | `F9 01:32:00 execName=Orca.exe cliBesideExec=true node=v24.22.3 electron=45.4.1` | — |
| F10 | worker가 받은 환경 변수 이름 목록 | (기대 없음, 목록을 적음) | 같음 | `envNames(21)=APPDATA,COMSPEC,ELECTRON_RUN_AS_NODE,GIT_TERMINAL_PROMPT,HOMEDRIVE,HOMEPATH,LOCALAPPDATA,LOGONSERVER,NUMBER_OF_PROCESSORS,ORCA_USER_DATA_PATH,PATH,PATHEXT,PROCESSOR_ARCHITECTURE,SYSTEMDRIVE,SystemRoot,TEMP,TMP,USERDOMAIN,USERNAME,USERPROFILE,WINDIR` | — |
| F11 | workspace.list에 봇 홈이 나옴 | 됨 | 같음 | `bots 5 ws.list rows under .orca/bots 5` | — |
| F12 | workspace.open으로 열림 | 됨 | 같음 | `workspace.open result={"opened":true}` | — |
| F13 | workspace.list id와 worktree ps id | 모름 | 다름 | `F13 worktree 26: worktreeId=id 0, address.worktree=id 26; folder 6: worktreeId=id 6, address.worktree=id 5` | 10 |
| F14 | 프레임 안 복사(execCommand) | 됨(누를 때) | 같음 | `copy-exec returned=true marker=bot-board-probe-exec-<n>` | — |
| F15 | 결정 대기 question 실제 값 | 코드에서 본 모양과 같음 | 같음 | `"question":{"eventId":"string","text":"string","gist":"string","decisions":[{"question":"string","replies":[{"label":"string","recommended":"boolean"}]}]}` | — |
| F16 | 항목 links의 kind 값 | `dispatch`, `pr`, `automation` | 다름 | `link kinds [ 'url', 'pr', 'automation', 'dispatch' ]` | 5.1 |
| X1 | 매니페스트 events 표기 | `{ "event": … }` | 다름 | `contributes.events[0].on: must be one of "workspace.created", …; contributes.events[0]: unknown key "event"` | 4.3 |
| X2 | backgroundSeconds 범위 표현 | 0, 60~600을 매니페스트로 표현 | 다름 | `contributes.settings[2].enum: must be at most 64 items` | 5.4 |
| X3 | 여러 개 고르기 질문(--multi)의 JSON 표현 | 질문 객체의 `multi: true` | 확인 못 함(관찰 데이터 없음) | `decisions multi absent×2` | — |
| X4 | 기다리는 중 항목의 status 값 | `waiting` | 같음 | `status planned×2 waiting×1 needs_you×2 done×114 canceled×4` | — |
| X5 | 기다리는 중 항목의 wait 모양 | `wait: { note }`(#4 추론) | 다름 | `wait null×122 {"text":"string","at":"number"}×1` | 5.1 |
| X6 | 다른 봇이 만든 항목의 madeBy 모양 | `madeBy: null`(#4 관찰) | 확인 못 함(관찰 데이터 없음) | `madeBy null×123` | — |

## 항목별 메모

- **F1, F2**: 패널이 뜰 때마다(7번) 인라인 스크립트 다음에 `main.ts`가 불렸고, `main.ts`가 패널 폴더 밖의 `../shared/outside.ts`를 불러 그 값을 찍었습니다. 타입 표기가 든 `.ts`가 빌드 없이 돌았습니다(측정).
- **F3~F6 공통(측정)**: 패널을 다시 연 뒤 읽은 로그 120줄(그 가운데 패널 줄 100) 어디에도 `visibilitychange`·`pagehide`·`resize` 줄이 없었습니다(0건). 상태를 찍은 줄 19개(문서 시작, `pageshow`, 10초마다의 `hb`)는 모두 `visibilityState=visible`(`hidden=false`)이었습니다. 패널 문서가 시작할 때 찍는 `boot` 줄은 7개(01:32:00, 01:33:18, 01:33:19, 01:33:22, 01:33:27, 01:33:52, 01:41:59)였고, 문서마다 걸어 둔 요청이 `seq=1`부터 다시 시작했습니다.
- **F3~F6 공통(추론)**: 위 시각을 조작 순서에 맞춰 본 해석입니다. 조작마다 표시를 남기지 않았고 패널 줄 전달이 실패를 삼키므로(위 "이 측정의 한계"), 어느 조작 뒤에 문서가 새로 시작했는지, 가려진 문서가 사라졌는지 살아 있었는지는 이 로그로 가를 수 없습니다. "가려지면 문서가 새로 뜬다"를 규칙으로 쓰지 않습니다.
  - **F3 사이드바 접기**: 첫 문서의 `hb`는 01:32:40이 마지막이고 다음 `boot`는 01:33:18입니다(측정). 그 틈이 사이드바를 접은 동안이라는 것은 추론입니다.
  - **F4 창 숨기기**: 01:33:18~01:33:27에 `boot`가 네 번 있고 앞의 셋은 1~5초 만에 다음 `boot`가 왔습니다(측정). 창 최소화가 이 가운데 어느 것과 맞는지, 최소화만으로 문서가 새로 시작하는지는 알 수 없습니다.
  - **F5 다른 탭**: 01:33:27에 시작한 문서의 마지막 `hb`는 01:33:37이고 다음 `boot`는 01:33:52입니다(측정). 그런데 그 문서에는 01:33:28부터 이미 드래그(④) 줄이 있어, 이 틈을 탭 전환(③)으로 특정할 수 없습니다.
  - **F6 패널 닫기**: 마지막 문서는 01:42:02의 복사 줄 뒤로 줄이 없고(01:42:09 무렵 와야 할 `hb`도 없음), `visibilitychange`·`pagehide` 줄도 없습니다(측정). 닫히는 문서의 마지막 요청이 전달되지 못했을 수 있어, 프레임 안에서 이 이벤트가 아예 일어나지 않았는지는 가르지 못합니다.
  - 네 조작 모두 판정을 `다름`으로 둔 근거는 "로그에 수신 0건, 찍힌 상태는 모두 `visible`"이라는 측정값입니다. 17절 "다르면" 열대로 **보임 판단을 "최근 30초 안에 포인터·키 입력이 있었는지"로** 바꿨습니다(8.5). 수신한 상태 19건은 모두 `visible`이었습니다(측정). 그 가운데 가려진 동안 찍혔다고 확인된 줄은 없어, 가려진 동안의 값은 확인하지 못했습니다. 그래서 소식만으로 보임을 판단할 수 없습니다.
- **F7**: 패널 문서 7개가 건 요청 7개가 모두 100초를 다 채워 worker가 답했고(`after=100002~100025ms`), `hold abort` 줄은 0개였습니다(측정). 첫 문서의 요청은 다음 문서들이 시작한 뒤인 01:33:40에, 마지막 문서의 요청은 패널을 닫은 01:42:05 무렵 뒤인 01:43:39에 답했습니다(측정). 패널 쪽 `hold resolved/rejected` 줄은 0개입니다. 패널을 닫아도 그 요청의 `signal`은 끊기지 않았습니다. 17절 "다르면" 열대로 열림 판단을 **15초 소식 + 45초 받침만으로** 바꾸고 `presence.hold`를 뺐습니다(4.1, 8.5, 9).
- **F7 관련 관찰(유휴 정리)**: 마지막 worker 응답(01:35:32)에서 351초 뒤인 01:41:23에 Orca가 `worker reaped after idle period`를 찍고 worker를 정리했습니다(측정, 한 번). 이것은 **상태바 항목과 타이머가 없고 패널만 있는 확인용 플러그인**([`tools/probe/orca-plugin.json`](../../tools/probe/orca-plugin.json))에서 본 것입니다. 제품은 상태바 항목이 있어 worker가 켜져 있는 내내 산다고 설계했고(4.3), 이 관찰은 그것을 확인하지도 반박하지도 않습니다. 상태바가 있는 제품 worker의 상주는 실제 부하 측정(#21)에서 확인합니다. 8.5에 이 조건을 적었습니다.
- **F8**: 포인터를 누를 때마다(15번) `setPointerCapture` 뒤 `captured=true`, `gotpointercapture`, `lostpointercapture`가 짝을 맞췄고 `pointercancel`은 0번이었습니다. 패널 밖까지 끈 3번은 프레임 밖에서도 `pointermove`가 계속 왔고(14~27개), 프레임 밖에서 놓은 `pointerup`도 받았습니다(측정). `gotpointercapture`는 `pointerdown` 뒤 57~173ms에 왔습니다. 7.2절은 그대로 둡니다.
- **F9**: worker 안에서 직접 찍은 `process.execPath`의 파일 이름이 `Orca.exe`였고, 그 폴더의 `resources\bin\orca.exe`가 있었습니다(`cliBesideExec=true`, 측정). 앞 측정(프로세스 표)과 같습니다. 12.2절의 실행 파일 후보 2번은 그대로 둡니다.
- **F10**: worker가 받은 환경 변수는 위 21개 이름이었습니다(값은 적지 않음, 두 번 활성화 모두 같음, 측정). `APPDATA`, `LOCALAPPDATA`, `USERPROFILE`, `ORCA_USER_DATA_PATH`, `ELECTRON_RUN_AS_NODE`가 있고 `ORCA_ENVIRONMENT`, `ORCA_PAIRING_CODE`는 없습니다. 12.2절 자식 환경 규칙(없을 때만 채움, `ORCA_USER_DATA_PATH` 유지, `ELECTRON_RUN_AS_NODE` 등 지움)이 이 목록과 어긋나지 않으므로 `같음`으로 적었습니다. 토큰처럼 보이는 이름은 없었습니다.
- **F11**: `workspace.list`는 32줄이었고 줄마다 `id, kind, name, project, projectId, path, branch, hostId`가 있습니다. 봇 5개마다 `kind: "folder"`, id `folder:<uuid>`, 경로 `<home>\.orca\bots\<slug>`인 줄이 하나씩 있고, 그 줄의 `name`은 봇 이름과 하나씩 맞았습니다. 이 줄들은 `project`, `projectId`, `branch`, `hostId`가 `null`입니다. `folder:` 뒤의 uuid는 봇 id가 아닙니다(측정). `worktree ps`에서도 이 경로의 줄은 `bot` 칸에 봇 **이름**(문자열)을 줍니다. 봇 id로 홈 경로를 바로 얻는 곳은 여전히 없습니다. 이동을 만드는 이슈에서 이름으로 맞출지 정해야 합니다.
- **F12**: 봇 홈 작업공간 하나의 id로 `workspace.open`을 한 번 불렀고 `{"opened":true}`가 왔습니다. 부르기 전 `worktree ps`에서 `isActive: false`였던 그 경로가 부른 뒤 `isActive: true`가 됐습니다(측정).
- **F13**: `orca worktree ps --json`의 `result.worktrees[]` 32줄과 `workspace.list`의 `workspaces[]` 32줄을 정규화한 경로로 맞추면 32줄 모두 짝이 맞습니다(측정). 분모는 `workspace.list`의 `kind`로 나눴습니다(폴더 6, Git worktree 26).
  - `worktrees[].worktreeId` = `workspaces[].id`: 폴더 6개 중 6개, Git worktree 26개 중 0개가 같습니다. Git worktree는 `<uuid>::<path>`와 `identity:wt2:local:<uuid>` 꼴로 다릅니다(측정).
  - 같은 `worktree ps` 줄의 `address.worktree`(문자열, `result.worktrees[].address.worktree`) = `workspaces[].id`: Git worktree 26개 중 26개, 폴더 6개 중 5개가 같습니다. 다른 1개는 `workspace.list`에서는 `kind: "folder"`, `worktree ps`에서는 `workspaceKind: "git"`인 줄입니다(측정).
  - 어느 id 키도 32줄 모두에서 맞지는 않으므로 id로 맞추지 않고 경로로 맞추며, `workspace.open`에는 `workspace.list`의 id를 넘깁니다. 10절에 두 키와 분모를 적었습니다.
- **F14**: `execCommand('copy')`는 세 번 모두 `true`를 돌려줬고, 측정 뒤 운영체제 클립보드를 한 번 읽어 마지막 마커와 같음을 확인했습니다(측정). 같은 프레임에서 `navigator.clipboard.writeText`는 세 번 모두 `NotAllowedError: … Write permission denied`로 거절됐습니다(측정). 복사는 `execCommand('copy')`로 해야 합니다. 10절에 적었습니다.
- **F15**: 첫 시도에서 읽은 열린 항목 4건 가운데 `question`이 객체인 것은 3건, `null`이 1건이었습니다. `bot item show`로 본 1건은 그 3건 가운데 하나(같은 `uid`)라서 따로 세지 않습니다. 서로 다른 `question` 객체 3개 모두 `eventId, text, gist, decisions[{question, replies[{label, recommended}]}]`였습니다(측정). 5.1절의 정규화 모델과 키가 맞습니다. 선택지에 설명이 없을 때 `detail` 키는 아예 없고, 한 개 고르기 질문에는 `multi` 키가 없습니다. `guards.ts`는 `detail`이 없으면 비우고 `multi`가 없으면 `false`로 읽어야 합니다.
- **F16**: 실제 `links[].kind`에 `url`이 있습니다(측정). 5.1절의 `links.kind`에 `'url'`을 더했습니다. 데모와 `guards.ts`는 후속 이슈가 맞춥니다.
- **X1**: 검증기는 `events` 항목에서 `event` 키를 거절하고 `on`을 요구합니다(#1과 같은 결과, 다시 잼). 4.3절 예시를 `{ "on": … }`로 고쳤습니다.
- **X2**: 설정 항목의 `oneOf`, `anyOf`, `exclusiveMinimum`은 모두 `unknown key`로 거절됩니다(측정, 첫 시도). 첫 시도의 정수 `enum` 사본은 사본에 worker 파일(`src/worker.ts`)이 없어서만 거절됐고, 그때는 `enum` 자체를 재지 못했습니다. 검토 때 0과 60~600의 정수 542개를 `enum`으로 늘어놓은 사본은 `contributes.settings[2].enum: must be at most 64 items`로 거절됐습니다(측정). 검증기가 `enum` 항목을 64개까지만 받아 0과 60~600(542개)을 늘어놓을 수 없습니다. 5.4절을 "설정 화면은 0~600을 받고 worker가 1~59를 처리(#7)"로 고쳤습니다.
- **X3**: 봇 5개의 항목 123건(닫힌 것 포함, 다음 쪽 없음)에서 결정 질문은 2개였고 둘 다 `multi` 키가 없는 한 개 고르기 질문이었습니다(측정). 여러 개 고르기일 때 `multi: true`가 붙는지는 관찰하지 못했습니다.
- **X4**: 기다리는 중 항목 1건의 `status`가 `"waiting"`이었습니다(측정). JSON의 상태 값은 밑줄 꼴(`needs_you`, `in_progress`, `waiting`)이고, CLI 인자 값(`--status needs-you`)과는 다릅니다.
- **X5**: 기다리는 중 항목 1건의 `wait`는 `{ text: string, at: number }`였고, 나머지 122건은 `null`이었습니다(측정). #4가 데모에서 추론한 `wait: { note }`는 틀렸습니다. 5.1절의 `wait: null | { text: string; at: number }`가 맞으므로 모양은 그대로 두고, 실측임과 `note`가 아님을 5.1절에 적었습니다. 데모와 `guards.ts`는 후속 이슈가 `{ text, at }`로 맞춥니다.
- **X6**: 두 번째 시도에서 읽은 123건 모두 `madeBy: null`이었습니다(측정). 이 값만으로는 표본에 다른 봇이 만든 항목이 있었는지 알 수 없어, `null`이 아닐 때의 모양도, 다른 봇이 만든 항목의 `madeBy`가 `null`인지도 가르지 못합니다. 보관한 상세 조회 1건의 생성 이벤트(`kind: "made"`)는 `actor.botId`가 `owner.botId`와 같았습니다(자기 봇이 만든 항목, 측정). 양성 확인 방법: `orca bot item show <번호> --json`의 생성 이벤트에서 `actor.botId`가 `owner.botId`와 다른 항목을 찾아 그 항목의 `madeBy`를 봅니다.

## 결정

- `다름`인 항목은 설계서의 해당 절을 이 브랜치에서 고쳤습니다: F3~F7은 4.1(Presence), 8.2(안 보임 조건, F3~F6), 8.5(열림·보임 감지), 9(`presence.hold` 삭제, `presence.report` 입력), 15(Presence 테스트), F13은 10(id 대신 경로), F16·X5는 5.1, X1은 4.3, X2는 5.4. `같음`인 F14에서 함께 본 클립보드 API 거절은 10절에 복사 방법으로 적었습니다. 17절 표의 결과 열을 이 문서에 맞췄습니다.
- `확인 못 함`인 X3·X6은 설계를 바꾸지 않습니다. 여러 개 고르기 질문이나 다른 봇이 만든 항목이 생기면 `orca bot item list --all --json`으로 다시 봅니다.
- `tools/probe/`는 다시 잴 수 있게 저장소에 남깁니다. 유휴 정리(F7 관련 관찰)는 상태바가 없는 확인용 플러그인에서 본 것이므로, 상태바가 있는 제품 worker의 상주는 실제 부하 측정(#21)에서 확인합니다.
- `tools/probe/`의 패널 문구(상태 줄, 드래그 상자, 복사 단추)는 측정 전용이고 제품 화면이 아니므로 한국어·영어 번역 표(설계서 14절) 대상이 아닙니다.
