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

대화 기록에 이미 차단 경로의 내용이 있으면 ON으로 바꿀 때 바로 켜지 않고 패널에서 한 번 묻는다. 확인 없이 켜려면 `/bhop on force`.
