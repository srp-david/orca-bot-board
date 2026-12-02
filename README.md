# orca-bot-board

Orca 봇들의 상태를 오른쪽 사이드바 패널 하나에서 보는 **읽기 전용** Orca 플러그인입니다(초안).

- 결정 대기: 지금 내 답이 필요한 것을 모아 봅니다.
- 봇 보드: 누가 누구에게 일을 넘기고 각자 무엇을 하는지 봅니다.
- 최근 흐름: 봇 사이에 오간 위임·질의·보고를 봅니다.

봇에게 답하거나 항목·작업자·자동화를 만들거나 고치지 않습니다. 데이터는 `orca` CLI의 읽기 명령으로만 읽습니다. 자세한 설계는 [docs/design.md](docs/design.md)에 있습니다.

지금은 저장소 뼈대만 있습니다. 화면은 아직 비어 있습니다.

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
| `visibleSeconds` | `20` | 15~120 | 패널이 보일 때 읽는 간격(초). 변화가 없으면 60초까지 늘어남 |
| `backgroundSeconds` | `60` | 0~600 | 패널이 안 보일 때 읽는 간격(초). 0이면 읽지 않고, 1~59는 60으로 봄 |
| `staleNeedsYouMinutes` | `30` | 5~1440 | 결정 대기를 "오래됨"으로 보는 기준(분) |
| `notifyStaleDecisions` | `false` | — | 기준을 넘긴 결정을 알림으로 알려 줌 |
| `correlateItems` | `false` | — | 같은 일로 보이는 항목을 칩으로 이어 보여 줌 |
| `animations` | `system` | `system`, `off` | `system`은 운영체제의 움직임 줄이기 설정을 따르고, `off`는 늘 끔 |
| `demoData` | `false` | — | 가짜 데이터만 보여 줌. 데이터를 읽는 `orca` 명령을 부르지 않음 |
| `orcaCli` | 비움 | — | `orca` 실행 파일의 절대 경로. 특이한 곳에 있을 때만 |
| `orcaDataDir` | 비움 | — | Windows에서 `APPDATA`로 쓸 절대 경로. 기본 추정이 틀릴 때만 |

## 구조

- `package.json`이 없습니다. 의존성도, 설치 스크립트도, 빌드 단계도 없습니다.
- TypeScript 파일을 Orca가 불러올 때 타입을 지워 바로 실행합니다.

## 테스트

Node 22.18 이상(24 권장)과 `orca` CLI가 필요합니다.

```sh
node --test test/*.spec.ts     # 순수 모듈과 지킴이 테스트
orca plugin validate .         # 매니페스트
orca plugin test .             # worker (가짜 호스트 위에서)
```

편집기 타입 검사가 필요하면 먼저 `orca plugin types .`로 `.orca/types`를 만듭니다(`.orca/`는 커밋하지 않습니다).

## 라이선스

MIT. [LICENSE](LICENSE)를 보세요.
