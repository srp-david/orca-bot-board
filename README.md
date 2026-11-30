# orca-bot-board

Orca 봇들의 상태를 오른쪽 사이드바 패널 하나에서 보는 **읽기 전용** Orca 플러그인입니다(초안).

- 결정 대기: 지금 내 답이 필요한 것을 모아 봅니다.
- 봇 보드: 누가 누구에게 일을 넘기고 각자 무엇을 하는지 봅니다.
- 최근 흐름: 봇 사이에 오간 위임·질의·보고를 봅니다.

봇에게 답하거나 항목·작업자·자동화를 만들거나 고치지 않습니다. 데이터는 `orca` CLI의 읽기 명령으로만 읽습니다. 자세한 설계는 [docs/design.md](docs/design.md)에 있습니다.

지금은 저장소 뼈대만 있습니다. 화면은 아직 비어 있습니다.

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
