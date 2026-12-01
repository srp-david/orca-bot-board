# bot-board-probe

[docs/adr/0001-panel-facts.md](../../docs/adr/0001-panel-facts.md)의 실측에 쓴 확인용 플러그인입니다. Bot Board 플러그인(저장소 루트)과 따로 불러오며, 그 코드와 섞이지 않습니다. 기능이 없고 로그만 남깁니다.

- 패널: 인라인 스크립트가 먼저 돌고 `main.ts`(TypeScript)가 `../shared/outside.ts`를 불러옵니다. `visibilitychange`·`pagehide`·크기 변화·10초마다의 상태, 걸어 둔 요청(`probe.hold`)의 결과, 드래그 상자의 포인터 캡처, 복사 단추 두 개(클립보드 API, `execCommand('copy')`)의 결과를 worker 로그로 보냅니다.
- worker: 시작할 때 `process.execPath`, 그 옆의 CLI가 있는지, 환경 변수 **이름** 목록을 로그에 남깁니다. `probe.hold`는 100초 동안 답하지 않고 들고 있다가 `signal`이 끊기면 그 사실을 남깁니다. `probe.workspaces`는 `workspace.list` 결과를, `probe.open`은 `workspace.open`을 한 번 부른 결과를 돌려줍니다.
- 쓰기 호출은 `workspace.open` 하나뿐이고, 사람이 `orca plugin dev request`로 부를 때만 돕니다.

로그에는 실제 경로·이름·id가 남습니다. 저장소에 옮길 때는 자리 표시(`<path>`, `<uuid>`)로 바꿉니다.

## 다시 재기

불러오기와 승인은 사람이 합니다.

```sh
orca plugin inspect tools/probe            # 요청하는 권한 확인
orca plugin dev load tools/probe           # 출력된 --approve <지문>을 붙여 다시 실행
orca plugin open local.bot-board-probe --panel probe
# 패널을 연 채로 사람이 사이드바 접기·창 숨기기·다른 탭·드래그·복사·패널 닫기를 한 뒤
orca plugin dev request local.bot-board-probe probe.env --json
orca plugin dev request local.bot-board-probe probe.workspaces --json
# 작업공간 열기는 한 번만. 화면이 그 작업공간으로 바뀝니다. id는 probe.workspaces 결과의 것
orca plugin dev request local.bot-board-probe probe.open --data '{"workspaceId":"<id>"}' --json
# 위 응답이 {"opened":true}인지 본 뒤에 로그를 저장해야 F12의 요청·응답 줄이 요약에 나옵니다
orca plugin logs local.bot-board-probe --json > logs.json
node tools/probe/summarize-logs.mjs logs.json   # ADR 근거 줄(F1~F10, F12, F14)을 이 출력에서 옮김. 세기만 하고 원인은 적지 않음
orca plugin dev unload tools/probe         # 끝나면
```

`logs.json`과 위 출력에는 실제 경로·이름·id가 들어 있으니 저장소에 넣지 않습니다.
