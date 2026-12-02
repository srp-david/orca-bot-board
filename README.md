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
