# 기여 규칙

main에는 직접 푸시하지 않는다. 모든 변경은 브랜치 → PR → CI 통과 → squash 머지로 들어간다.

## PR 제목 = 커밋 메시지

squash 머지라서 PR 제목이 그대로 main의 커밋 메시지가 된다. [Conventional Commits](https://www.conventionalcommits.org/ko/v1.0.0/) 형식을 쓴다.

```
<type>(<scope>): <한국어 요약>
```

```
feat(mod): baze.md를 Ajou 요청에 주입
fix(mod): 402 뒤 잔액 회복 시 복귀 안 되던 문제
docs: DESIGN 검증 표 갱신
```

| type | 언제 |
|---|---|
| `feat` | 기능 추가 |
| `fix` | 버그 수정 |
| `refactor` | 동작이 같은 구조 변경 |
| `test` | 시험만 추가·수정 |
| `docs` | 문서만 |
| `ci` | 워크플로·dependabot |
| `chore` | 그 밖의 잡일 (설정, 버전) |

- scope는 선택이다: `mod`, `cli`, `codex`
- 요약은 한국어, 끝에 마침표 없이
- PR 안의 작업 커밋은 squash로 합쳐지니 형식이 자유롭다

## 브랜치

`<type>/<짧은-설명>`, type은 위 표와 같다.

```
feat/m2-baze-md
fix/resume-after-402
ci/node-version
```

머지되면 브랜치는 지운다.

## 언어

| 대상 | 언어 |
|---|---|
| 코드, 식별자, 코드 주석 | 영어 |
| DESIGN, README, PR 본문 | 한국어 |
| 사용자에게 보이는 메시지 (`/bhop`, 토스트, 아래 줄, 패널) | 한국어, 합쇼체 (~입니다, ~합니다) |

## PR 본문

템플릿(Why / What / How / Verification / Checklist)을 채운다. Verification에는 실제로 돌린 검사만 적고, 못 돌린 검사(실제 402, Opus, 앱 UI 등)는 이유를 함께 적는다.

## 검사

CI가 PR마다 돌린다. 로컬에서 먼저 돌리려면:

```sh
node --test "mod/test/*.unit.mjs"                                  # 단위
npx -y -p typescript@5.9.3 tsc --noEmit --strict --noUncheckedIndexedAccess --target es2023 --lib es2023,dom mod/hooks/carry.ts mod/hooks/credit.ts mod/hooks/gateway.ts mod/hooks/guard.ts mod/hooks/memory.ts mod/hooks/mode.ts mod/hooks/models.ts mod/hooks/scan.ts mod/hooks/view.ts  # 타입 (엔진 없는 모듈)
claude plugin test mod                                             # UI (아래 줄, 패널, ON 확인)
CLAUDE_BIN=<Claude Code 2.1.334 이상> node mod/test/e2e.mjs         # 가짜 서버 e2e
claude plugin validate mod                                         # 모드 검증
claude plugin validate .                                           # 마켓플레이스 파일 검증
```

실제 Ajou 게이트웨이로 시험할 땐 본인 키만 쓴다. 키, 개인 경로, 개인 저장소 이름은 커밋하지 않는다.

## 코드 구조

- `mod/hooks/register.tsx`: 훅 등록, 요청 경로, 켜고 끄기, 패널
- `mod/hooks/run.ts`: 분석 명령의 실행. 범위 정하기, 에이전트 시작, 답 모으기, 중지
- `mod/hooks/recall.ts`: 아님으로 판정한 후보의 저장과 확인. 규칙은 `memory.ts`에 있다
- `mod/hooks/io.ts`: 함께 쓰는 키, 차단 경로, 링크 확인
- `mod/hooks/guard.ts`: 차단 규칙과 경로 해석. 경로의 표기를 푸는 코드는 여기에만 둔다
- 나머지 `mod/hooks/*.ts`: 엔진 없이 시험하는 규칙

`$`는 이름으로 부르는 함수에만 넘긴다. 콜백이나 객체에 담긴 함수에 넘기면(`r.after($)`) 모듈 전체가 로드되지 않는다. 상태(`atom`)도 만든 파일 안에서만 읽고 쓰고, 다른 파일에는 함수로 내준다.

## 버전

`mod/.claude-plugin/plugin.json`의 `version`은 마일스톤마다 올린다 (M2 = 0.2.0, M3 = 0.3.0 …). 릴리스 태그는 배포(M5)부터 붙인다.
