# bazehop

아주대 BAZE(FactChat) 크레딧을 Claude 앱 안에서 먼저 쓰고, 떨어지면 개인 계정으로 이어 쓰는 Claude Code 모드. 명령은 `/bhop`.

> **비공식 도구다.** Mindlogic·아주대와 관계없다. 개발 중이다.

- 설계: [DESIGN.md](DESIGN.md)
- 기여 규칙: [CONTRIBUTING.md](CONTRIBUTING.md)
- 키는 본인 것만 쓰고 공유하지 않는다.
- Ajou로 간 요청은 Mindlogic 게이트웨이와 AI 제공사를 거치며, 학교 관리자가 볼 수 있다고 가정한다. 자세한 내용은 DESIGN.md 12장.

## 설치

Claude Code 2.1.334 이상이 필요하다. 설치해도 기본은 OFF이고, 켜기 전에는 모든 요청이 개인 계정으로 간다.

1. 본인 Ajou 키로 로그인한다: `npx @mindlogic-ai/baze login`
2. 모드를 설치한다.
   - 터미널: `/plugin install bazehop --marketplace taerim0/bazeHop`
   - 데스크톱 앱: 입력창 옆 + → Plugins → Add marketplace에 `taerim0/bazeHop` → Add plugin
3. 새 세션에서 입력창 아래 `BHOP` 버튼이나 `/bhop on`으로 켠다.

개발할 땐 클론한 폴더를 등록한다. 설치본이 그 폴더를 직접 읽어서, 고친 뒤 `/reload-plugins`만 하면 된다.

```sh
claude plugin marketplace add <클론한 폴더>
claude plugin install bazehop@bazehop
```

## 모드

켜져 있을 때 어떤 요청을 Ajou로 보낼지 고른다. 패널에서 고르거나 `/bhop mode <이름>`으로 바꾸고, 고른 모드는 다음 세션에도 유지된다.

| 모드 | 이름 | Ajou를 쓰는 때 | 메인 대화 |
|---|---|---|---|
| 전부 Ajou (기본) | `ajou-first` | 항상 | Ajou |
| 서브에이전트만 · 요청할 때만 | `subagents` | "Haiku 서브에이전트로 찾아 줘"처럼 요청할 때 | 개인 계정 |
| 서브에이전트만 · 알아서 | `subagents-auto` | 읽을 것이 많은 작업이면 Claude가 알아서 맡길 때 | 개인 계정 |

- `요청할 때만`은 켜 두기만 하면 크레딧이 거의 줄지 않는다. 서브에이전트를 쓰라고 말해야 한다.
- `알아서`는 메인 대화에 "탐색·요약은 `bazehop:reader`에 맡겨라"라는 안내를 넣는다. `bazehop:reader`는 파일을 읽기만 하는 Haiku 에이전트로, 기본 서브에이전트보다 가볍다. 다른 모드에서도 "Haiku 서브에이전트로"라고 말하면 기본 에이전트를 쓴다. 끄거나 크레딧이 소진되면 안내를 거둔다. 맡길지는 Claude가 판단하므로 매번 맡기지는 않는다.
- 서브에이전트만 보내는 두 모드는 켠 뒤에 시작한 서브에이전트부터 적용된다.

어느 모드든 크레딧이 소진되면 개인 계정으로 넘어간다. 서브에이전트는 메인과 같은 모델을 쓸 수 있으니, 비싼 모델이면 크레딧이 빨리 준다.

## baze.md

Ajou로 보내는 요청에서만 전역 CLAUDE.md 대신 쓰는 규칙 파일이다. 개인 계정 요청에는 들어가지 않는다.

- `~/.bhop/baze.md`: 모든 프로젝트 공통
- `<프로젝트 루트>/baze.md`: 그 프로젝트에만

```markdown
- 한국어로, 결론 먼저, 짧게
- 요청 범위만 고치고, 테스트 후 보고
- 큰 파일 통째로 읽지 않기 (크레딧 절약)
- .env, 키 파일은 읽지도 언급하지도 않기
```

`/bhop status`로 두 파일이 적용되는지 확인할 수 있다.

## 차단 경로

Ajou로 보내는 중에는 `.env`, 키 파일, `~/.ssh`, `~/.aws`, `~/.baze` 같은 경로를 다루는 도구 호출을 거절한다. 개인 메모 폴더처럼 더 막을 경로는 `~/.bhop/blocked`에 한 줄씩 적는다.

```
# /가 있으면 그 경로와 아래 전부
~/notes/private
# /가 없으면 파일 이름 패턴
secrets.*
```

서브에이전트만 보내는 모드에서는 그 서브에이전트에만 적용한다. 메인 대화가 읽은 내용을 서브에이전트에게 직접 적어 보내면 그 글은 Ajou로 간다.

대화 기록에 이미 차단 경로의 내용이 있으면 ON으로 바꾸거나 켠 채로 `ajou-first`로 바꿀 때 바로 적용하지 않고 패널에서 한 번 묻는다. 확인 없이 켜려면 `/bhop on force`.
