# AI API 부품 (ai-api-request 에서 복사)

- 제공사: anthropic, openai
- 통신 방식: anthropic-messages, openai-chat, openai-responses
- 구독 로그인: `login.ts` (공식 OAuth. 콜백 서버 `login-callback.ts` 는 Node 전용), `cli.ts` (공식 CLI 경유: claude-code, codex. Node 전용). 방식별 정책은 키트의 `docs/login.md`
- 복사한 키트 커밋: `e4b7250`

## 조건
- ESM 프로젝트(`package.json` 에 `"type": "module"` 또는 번들러). import 에 `.ts` 확장자를 쓰므로 tsconfig 에 `allowImportingTsExtensions`(+ `noEmit` 또는 번들러), Node 직접 실행은 22.18+.
- 런타임 의존성 없음 (`fetch` 만 씀).

## 고쳐도 되는 것
`generated/` 밖의 모든 파일(`core/`, `protocols/`, `cli/`, `request.ts`, `login.ts`, `cli.ts` 등)은 이 프로젝트에 맞게 마음대로 고치거나 줄여도 된다.

## 고치지 말 것
`generated/` 는 제공사·모델 사실(필드 이름, 모델 제약, 가격)이다. 틀렸으면 키트의 `spec/` 을 고치고 다시 export 한다.

## 최신인지 확인
키트 폴더에서 `node scripts/export.ts --check <이 폴더>`. 키트에서 바뀐 파일과 여기서 고친 파일을 나눠 보여 준다.

## 여기서 고친 것 (다시 export 할 때 손으로 합칠 것)
- `cli/run.ts`: 이미 취소된 실행은 띄우지 않음(`Exit.aborted`) · SIGTERM 뒤 `KILL_GRACE_MS`(3초, `kill_grace_ms`) 지나도 살아 있으면 SIGKILL(취소·시간 초과·읽기 멈춤 모두) · `runText` 에 작업 폴더·취소 · 변환기 `prepare` 단계(`PrepareContext`).
- `cli.ts`: 취소 확인 후 실행 · 띄우기 직전 `adapter.prepare`(실행과 같은 명령·환경·작업 폴더).
- `cli/codex.ts`: 내장 도구를 끈 실행이면 `prepare` 가 `codex mcp list --json` 으로 사람이 등록한 MCP 서버를 읽어, 앱이 `extra_args` 로 붙인 것 말고 모두 `-c mcp_servers.<이름>.enabled=false` 로 끈다. 목록 실패·끌 수 없는 이름이면 실행하지 않는다(`unsupported`, `cli_mcp_check_failed`).
- `onboarding.ts`(키 확인 함수 등 뺌), `describe.ts`·`index.ts`·`login.ts`·`login-callback.ts`(지움): 이 프로젝트에 쓰지 않는 부분.
