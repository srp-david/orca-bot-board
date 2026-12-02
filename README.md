# orca-bot-board

Orca 봇들의 상태를 오른쪽 사이드바 패널 하나에서 보는 **읽기 전용** Orca 플러그인입니다(`v0.1.0`). `trusted-worker`로 돌고, 의존성도 빌드 단계도 없습니다. Orca 1.4.259 이상이 필요합니다.

## 무엇을 하는지

| 화면 | 보여 주는 것 |
|---|---|
| **결정 대기** | 지금 내 답이 필요한 것, 기다리는 중인 것, 이상 신호. 질문 전문과 선택지, 지난 대화를 펼쳐 봄 |
| **봇 보드** | 누가 누구에게 일을 넘기고 각자 무엇을 하는지. 관계 그래프(420px 미만은 들여 쓴 트리, 420px 이상은 층별 배치)와 상태 목록을 오감 |
| **최근 흐름** | 봇 사이에 오간 위임·질의·보고·완료 메일 |

- 위쪽 스코어보드가 실행 중·결정 대기·막힘·실패 수를 보여 주고, 누르면 해당 화면으로 갑니다.
- 상태바 뱃지가 결정 대기 수를 보여 주고, 누르면 패널을 열거나 오른쪽 사이드바를 닫습니다. 명령 팔레트에도 "Bot Board: open or close"와 "Bot Board: refresh"가 있습니다.
- 봇, 에이전트, 작업자를 누르면 그 작업공간이나 터미널로 이동합니다.
- 봇 사이의 관계는 메일과 항목에서 추론해 설정 없이 배치합니다. 보드의 편집 모드에서 드래그나 메뉴로 상하 관계, 그룹, 순서를 고치면 저장합니다. 고치는 것은 이 플러그인의 배치뿐입니다.

선택지는 표시일 뿐입니다. 봇에게 답하거나 항목·메일·작업자·자동화를 만들거나 고치지 않습니다. 답은 Orca의 항목 화면에서 합니다. 자세한 설계는 [docs/design.md](docs/design.md)에 있습니다.

## 권한과 쓰는 곳

Orca가 설치할 때 물어보는 권한은 여섯 가지입니다.

| 권한 | 쓰는 호출 | 쓰지 않는 호출 |
|---|---|---|
| `storage:own` | `storage.get`, `storage.set`, `storage.delete`: 보드 배치와 초기화 직전 사본, 관계 근거 집계, 이미 알린 결정의 키, 화면 설정(마지막 탭 등) | `storage.keys`, `secrets.*` |
| `settings:own` | `settings.get`: 아래 설정을 읽고 바뀌면 다시 읽음 | `settings.set` |
| `workspace:read` | `workspace.list`: 이동할 작업공간 찾기. `workspace.created`·`workspace.removed` 이벤트: 다시 읽을 때 알기 | `workspace.readContext`, `project.list`, `terminal.list`, `terminal.read` |
| `agent:read` | `agent.status.changed` 이벤트: 다시 읽을 때 알기 | `agents.list`, `agent.listSessions` |
| `workspace:write` | `workspace.open`, `terminal.focus`: 누른 곳으로 이동. `commands.run`(`sidebar.right.toggle`만): 오른쪽 사이드바 닫기 | `workspace.rename`, `workspace.create`, `project.setHidden`, `editor.open`, `terminal.sendText`, `terminal.create`, `terminal.close`, `agent.launch`, `automation.*` |
| `notifications:show` | `notifications.show`: 오래 기다린 결정 알림. `notifyStaleDecisions`를 켰을 때만 | 꺼져 있거나 데모 데이터를 볼 때의 `notifications.show` |

- `workspace:write`의 승인 문구는 실제 쓰임보다 넓습니다(이름 변경, 프로젝트 숨기기 등 포함). 이 플러그인은 위의 세 호출만 씁니다.
- 이 밖에 `statusBar.update`로 자기 상태바 항목의 글·색·툴팁을 바꿉니다.
- `trusted-worker`라서 worker는 사용자 계정 권한으로 도는 Node 프로세스입니다. 아래의 `orca` 읽기 명령과 아바타 그림 읽기에 씁니다.
- `host.call`로 부르는 이름이 허용 목록 밖에 있으면 `test/host-calls.spec.ts`가 실패합니다.

## 읽는 것과 하지 않는 것

데이터는 `orca` CLI의 읽기 명령으로만 읽습니다. 실행하는 명령은 아래 11개뿐이고 [src/reader/allowlist.ts](src/reader/allowlist.ts)에 모양째로 적혀 있습니다. 앞의 아홉은 데이터 읽기, 뒤의 둘은 상태바를 눌러 자기 패널을 여는 화면 이동입니다. 여기 없는 모양은 실행 전에 거절합니다.

| 명령 | 읽는 것과 쓰는 때 |
|---|---|
| `bot list --json` | 봇 목록 |
| `bot item list --bot <UUID> [--status <상태>] [--limit <1-100>] [--cursor <커서>] --json` | 봇의 항목 |
| `bot item show <항목 번호> --json` | 항목 하나의 지난 대화. "지난 대화 보기"를 누를 때만 |
| `bot work list --bot <UUID> --json` | 봇이 시작한 작업 |
| `bot chats --bot <UUID> --json` | 봇의 채팅. 메일 주소를 봇으로 풀 때 씀 |
| `worktree ps --limit <1-500> --json` | 작업공간과 에이전트 상태 |
| `automations list --json` | 자동화 |
| `orchestration inbox --limit <1-100> --full --json` | 봇 사이의 최근 메일 |
| `orchestration worker-list [--limit <1-100>] --json` | 감독 작업자 |
| `plugin list --json` | 화면 이동: 이 플러그인의 키 찾기 |
| `plugin open <이 플러그인의 키> --panel board --json` | 화면 이동: 자기 패널 열기 |

- `<상태>`는 `planned`·`in-progress`·`waiting`·`needs-you`·`done`·`canceled` 중 하나, `<항목 번호>`는 1~9자리 숫자입니다. 봇 이름, 메일 내용, 경로는 인자에 들어가지 않습니다.
- shell 없이 절대 경로와 인자 배열로 한 번에 하나씩 실행합니다.

하지 않는 것:

- 메일을 소비하거나 보내지 않습니다: `orchestration check`, `orchestration send`, `orchestration reply`.
- 항목을 만들거나 고치지 않습니다: `bot item add`, `bot item set`, `bot item comment`, `bot item done`, `bot item cancel`.
- 작업자와 자동화를 만들거나 멈추지 않습니다: `orchestration worker-start`, `orchestration worker-stop`, `automations create`, `automations edit`, `automations remove`.
- 터미널에 입력하지 않습니다: `terminal send`. 권한 확인을 대신 누르지 않습니다.
- 네트워크 요청을 하지 않고 사용 기록을 모으지 않습니다. 자기 저장소 밖에 파일을 쓰지 않습니다.

`src/`에 쓰기 명령이나 `orca-reader.ts` 밖의 프로세스 실행이 들어가면 `test/write-commands.spec.ts`가 실패합니다.

## 설정

아무것도 정하지 않아도 동작합니다.

| 설정 | 기본 | 범위 | 뜻 |
|---|---|---|---|
| `language` | `ko` | `ko`, `en`, `auto` | 화면 언어. `auto`는 패널에서 Orca 화면 언어를, 상태바와 알림에서 worker의 로캘을 따름 |
| `visibleSeconds` | `20` | 15~120 | 패널이 보일 때 읽는 간격(초). 설정값이 60초 미만이면 변화가 없을 때 최대 60초까지 늘어나고, 60초 이상이면 설정값을 유지합니다. |
| `backgroundSeconds` | `60` | 0~600 | 패널이 안 보일 때 읽는 간격(초). 0이면 읽지 않고, 1~59는 60으로 봄 |
| `staleNeedsYouMinutes` | `30` | 5~1440 | 결정 대기를 "오래됨"으로 보는 기준(분) |
| `notifyStaleDecisions` | `false` | — | 기준을 넘긴 결정을 알림으로 알려 줌 |
| `correlateItems` | `false` | — | 같은 일로 보이는 항목을 칩으로 이어 보여 줌 |
| `animations` | `system` | `system`, `off` | `system`은 운영체제의 움직임 줄이기 설정을 따르고, `off`는 늘 끔 |
| `demoData` | `false` | — | 가짜 데이터만 보여 줌. 데이터를 읽는 `orca` 명령을 부르지 않음 |
| `orcaCli` | 비움 | — | `orca` 실행 파일의 절대 경로. 특이한 곳에 있을 때만 |
| `orcaDataDir` | 비움 | — | Windows에서 `APPDATA`로 쓸 절대 경로. 기본 추정이 틀릴 때만 |

## 한계

- Orca에 특정 항목이나 특정 채팅을 바로 여는 호출이 없습니다. 봇의 홈 작업공간까지만 이동하고, 항목 번호를 적어 두고 복사 버튼(`execCommand('copy')`)을 둡니다.
- 이 컴퓨터의 Orca만 읽습니다. 연결된 다른 Orca 서버의 봇은 보이지 않습니다.
- 봇을 아무 좌표에나 놓을 수 없습니다. 상하 관계, 그룹, 순서만 저장합니다.
- 관계, 정체·이상 신호, 연결 항목은 읽은 값으로 미룬 추정입니다. 신호와 연결 항목은 화면에도 추정이나 확실한 정도를 적습니다.
- 봇이 많아지면 호출 수 대신 한 바퀴 도는 시간이 늘어납니다. 급하지 않은 봇의 항목은 몇 분 전 값일 수 있고, 봇마다 항목을 읽은 때를 보여 줍니다.
- 최근 흐름은 최근 메일 50건에서 만듭니다.

## 설치와 제거

설치 명령은 처음에 요청하는 권한과 승인 지문을 보여 주고 멈춥니다. 확인한 뒤 지문을 붙여 다시 실행합니다.

```sh
orca plugin install srp-david/orca-bot-board
orca plugin install srp-david/orca-bot-board --approve <지문>
```

저장소를 받아 둔 폴더를 개발 플러그인으로 불러올 수도 있습니다.

```sh
orca plugin dev load <플러그인 폴더>
orca plugin dev load <플러그인 폴더> --approve <지문>
```

패널은 상태바의 "봇 보드"나 명령 팔레트로 엽니다. 먼저 화면만 보려면 설정에서 `demoData`를 켭니다.

제거할 때는 `orca plugin list`에서 키를 확인합니다.

```sh
orca plugin uninstall <플러그인 키>        # 설치한 플러그인
orca plugin dev unload <플러그인 폴더>     # 개발 폴더
```

## 화면 미리보기

익명 데모 데이터(`demo/fixtures/hub.json`)를 이 저장소의 패널 코드로 그린 화면입니다. Chromium에 Orca의 밝은 테마와 어두운 테마 변수를 주어 찍었고, 봇과 항목은 모두 가짜입니다.

| 결정 대기 (밝은 테마, 380px) | 최근 흐름 (어두운 테마, 380px) |
|---|---|
| ![결정 대기 탭: 답이 필요한 항목 4건이 오래 기다린 순서로 놓이고, 카드마다 질문과 선택지, 봇으로 이동과 항목 번호 복사 버튼이 있다](docs/screenshots/decisions-light.png) | ![최근 흐름 탭: 지난 1시간 요약 아래에 봇 사이의 위임과 보고 메일이 최신순으로 있다](docs/screenshots/flows-dark.png) |

패널 폭이 420px 미만이면 봇 보드를 들여 쓴 트리로, 420px 이상이면 층별로 그립니다.

| 봇 보드, 좁은 폭 (어두운 테마, 380px) | 봇 보드, 넓은 폭 (밝은 테마, 680px) |
|---|---|
| ![좁은 폭 봇 보드: hub 아래에 하위 봇 다섯이 한 줄씩 들여 쓰여 선으로 이어진다](docs/screenshots/board-narrow-dark.png) | ![넓은 폭 봇 보드: 위층의 hub에서 아래층의 하위 봇 다섯으로 선이 내려간다](docs/screenshots/board-wide-light.png) |

## 실제 부하 측정

2026-12-03에 로컬 Orca에서 이 플러그인(`0.1.0`, `trusted-worker`)이 실행한 `orca` 호출을 10분씩 두 구간 셌습니다. 기본 설정(`visibleSeconds` 20, `backgroundSeconds` 60)이고 데모 데이터는 껐습니다. 두 구간 모두 상한 안이었습니다.

| 구간 | 10분 합계 | 분당 평균 (상한) | 어느 60초든 최대 (상한) |
|---|---|---|---|
| 보임: 패널 하트비트를 15초마다 보냄 | 179회 | 17.9회 (20회) | 23회 (32회) |
| 안 보임: 하트비트를 멈추고 55초 뒤부터 | 60회 | 6.0회 (6회) | 8회 (12회) |

- 호출한 명령은 모두 위 허용목록의 데이터 읽기 명령이고, 쓰기 명령은 0건입니다.
- 측정하는 동안 worker 재시작과 오류는 0회였습니다.
- 상한은 봇 수와 상관없습니다([docs/design.md](docs/design.md) 8.2절). 상태바를 눌러 자기 패널을 여는 화면 이동 명령은 이 상한에 들지 않습니다.

## 구조

- `package.json`이 없습니다. 의존성도, 설치 스크립트도, 빌드 단계도 없습니다.
- TypeScript 파일을 Orca가 불러올 때 타입을 지워 바로 실행합니다.

## 테스트

Node 22.18 이상(24 권장)과 `orca` CLI가 필요합니다.

```sh
node --test test/*.spec.ts     # 순수 모듈과 지킴이 테스트
orca plugin validate .         # 매니페스트
orca plugin test .             # worker (가짜 호스트 위에서)
orca plugin types .            # 편집기용 타입(.orca/types)
```

`.orca/`는 커밋하지 않습니다. 이 README의 권한·명령·설정 표가 매니페스트와 코드에 맞는지는 `test/readme-sync.spec.ts`가 봅니다.

## 라이선스

MIT. [LICENSE](LICENSE)를 보세요.
