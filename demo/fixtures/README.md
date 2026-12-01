# 데모 데이터(`demo/fixtures`)

`node demo/make-fixtures.ts`가 고정 기준 시각(`2026-10-01T09:00:00.000Z`, `1790845200000`)에서 결정적으로 생성하는 익명 가짜 데이터입니다. 모든 봇·항목·작업공간·자동화·메일은 가짜 이름과 가짜 UUID(`00000000-0000-4000-8000-…`), 가짜 경로(`/demo/…`)만 사용합니다.

## 파일 형식

각 `<scenario>.json`은 `{ "baseTime": <epoch ms>, "responses": { "<명령 키>": <CLI JSON 출력> } }` 구조입니다. 명령 키는 `docs/design.md` 12.1절의 데이터 읽기 명령 9개를 선택 인자 없는 정규형으로 공백 하나로 이은 문자열입니다.

## 시나리오별 의도

| 파일 | 봇 수 | 의도 |
|---|---|---|
| `flat.json` | 5 | 평면형. 봇 간 위임·보고 메일이 없어 모두 뿌리 노드로 배치됨 |
| `hub.json` | 6 | 허브형. `hub` 1개가 나머지 5개 봇에 일을 위임하고 보고를 받음. 결정 대기 6가지 경우와 정체·이상 신호 6가지를 모두 포함 |
| `layered.json` | 7 | 다단 계층형. `hub` → `lead-1`/`lead-2` → `worker-1`~`4`의 깊이 2 트리와 층간 질의 메일 |
| `mesh.json` | 5 | 메시형. 여러 봇이 서로 동등한 횟수로 위임 메일을 주고받아 상호 쌍이 주 계층보다 많음 |
| `isolated.json` | 8 | 고립 섞임. 연결된 무리(`hub`→`bot-a`/`bot-b`, `bot-c`↔`bot-d`)와 연결 없는 고립 봇 3개(`bot-e`~`bot-g`) |
| `large.json` | 50 | 큰 데이터. `hub` 1 + `lead-1`~`5` + `worker-1`~`20` + `bot-a`~`x`로 구성된 50봇 규모 시나리오 |

## 이름 규칙

익명성 지킴이(`test/guards.ts`의 `checkAnonymity`)가 fixture JSON의 이름·id·경로 필드를 아래 규칙으로 검사합니다.

- 봇 이름: `hub`, `bot-<영소문자 1~3자>`, `lead-<숫자>`, `worker-<숫자>`
- 그 밖의 이름(채팅·항목·작업공간·작업자·자동화·브랜치·저장소·호스트 등): `<봇 이름 꼴 또는 허용 낱말>-<숫자>`. 허용 낱말은 `home`, `chat`, `thread`, `ws`, `worktree`, `branch`, `repo`, `env`, `auto`, `agent`, `conv`, `host`, `line`, `demo`, `group`뿐입니다. 실제 이름에 `-1`만 붙인 꼴을 막으려고 "아무 영소문자 낱말"이 아니라 고정 목록을 씁니다(그래서 `archive-1`은 위반).
- id 꼴 값(`hostScope.hostIds[]`, `childWorktreeIds[]`, 자동화 `sourceContext.hostId`): 가짜 UUID(`00000000-0000-4000-8000-…`) 또는 위 이름 꼴
- 경로(`path` 키): `/demo/…` 아래만. 구성요소에 `.`·`..`는 쓸 수 없습니다(`/demo/../outside`는 위반).

새 낱말이 필요하면 `test/guards.ts`의 `DEMO_WORD_STEM` 목록에 일반 명사만 더하고(사람·회사·프로젝트 이름 금지), 이 목록도 함께 고칩니다.

## 추론한 필드

실측 표본에 관찰되지 않아 CLI 도움말에서 추론해 넣은 필드와 값은 아래와 같습니다(#2 실측에서 확인 대상).

1. **여러 개 고르기(`multi`)**: 결정 질문 객체(`item.question.decisions[]`, `events[].data.ask.questions[]`)에 `multi: true`를 선택 필드로 둠(없으면 한 개 고르기).
2. **기다리는 중 상태(`status`)**: 항목 `status`에 `waiting`과 `in_progress`를 사용. 이 두 상태에 딸려 `bot item list`의 `counts`에도 `in_progress`·`waiting` 키가 생김(표본의 `counts` 키는 늘 있는 `done`과 선택 키 `canceled`·`needs_you`·`planned`뿐이고, 생성기는 `done`을 늘 넣음, 없으면 `0`).

**기다리는 이유(`wait`)는 실측 모양입니다**(#2 측정): `waiting` 항목의 `wait`는 `{ "text": "<한 줄 설명>", "at": <기다리기 시작한 epoch ms> }`이고, 그 밖의 항목은 `wait: null`입니다. 생성기는 `at`에 그 항목의 마지막 활동 시각을 넣습니다.

보조로, 필드 자체는 실측에 존재하나 표본 시점에 관찰되지 않았던 상태 값(`worktree ps` 에이전트 `state: "blocked"`, `orchestration worker-list`의 `state: "failed"` / `outcome: "failed"`(끝난 작업자의 `outcome`은 표본처럼 생략하고, 표본 밖 값은 이 `failed`뿐), `orchestration inbox`의 `type: "question"`)도 6.5절 신호·6.2절 질의 흐름을 표현하기 위해 포함했습니다. `src/model/guards.ts`는 추론한 두 필드를 모두 선택 필드로 느슨하게 읽습니다.
