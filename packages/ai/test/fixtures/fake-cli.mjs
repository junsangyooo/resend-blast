#!/usr/bin/env node
// 시험용 가짜 CLI. 진짜 CLI 대신 띄워 변환기를 키·구독 없이 시험한다.
//   FAKE_CLI_FIXTURE  stdout 으로 내보낼 JSON 줄 파일
//   FAKE_CLI_RECORD   받은 인자·stdin·일부 환경변수·작업 폴더를 적을 파일
//   FAKE_CLI_EXIT     종료 코드 (기본 0), FAKE_CLI_STDERR  stderr 로 낼 글
//   FAKE_CLI_SLEEP_MS 출력 전에 기다릴 시간 (취소 시험용)
//   FAKE_CLI_IGNORE_TERM=1 이면 SIGTERM 을 무시하고, 그 뒤 stdout 에 {"type":"ready"} 한 줄 (멈춘 CLI: SIGKILL 시험용)
//   --version 이면 "9.9.9 (fake)". 로그인 확인 명령(auth status / login status)이면 FAKE_CLI_STATUS_STDOUT·_STDERR·_EXIT
//   mcp list --json 이면 FAKE_CLI_MCP_LIST(기본 '[]')·FAKE_CLI_MCP_EXIT, 받은 것은 FAKE_CLI_MCP_RECORD 에 적는다
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

if (process.env.FAKE_CLI_IGNORE_TERM === '1') {
  process.on('SIGTERM', () => {});
  process.stdout.write('{"type":"ready"}\n');
}
const args = process.argv.slice(2);
const chunks = [];
process.stdin.on('data', (d) => chunks.push(d));
process.stdin.on('end', () => {
  const env = {};
  for (const k of ['ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'CLAUDE_CODE_OAUTH_TOKEN', 'GEMINI_SYSTEM_MD']) env[k] = process.env[k] ?? null;
  const system_md = process.env.GEMINI_SYSTEM_MD && existsSync(process.env.GEMINI_SYSTEM_MD) ? readFileSync(process.env.GEMINI_SYSTEM_MD, 'utf8') : null;
  if (process.env.FAKE_CLI_RECORD) writeFileSync(process.env.FAKE_CLI_RECORD, JSON.stringify({ args, stdin: Buffer.concat(chunks).toString('utf8'), env, system_md, cwd: process.cwd() }));
  if (args.includes('--version')) {
    console.log('9.9.9 (fake)');
    return;
  }
  if (args[0] === 'mcp' && args[1] === 'list') {
    if (process.env.FAKE_CLI_MCP_RECORD) writeFileSync(process.env.FAKE_CLI_MCP_RECORD, JSON.stringify({ args, cwd: process.cwd(), codex_home: process.env.CODEX_HOME ?? null }));
    process.stdout.write(process.env.FAKE_CLI_MCP_LIST ?? '[]');
    process.exitCode = Number(process.env.FAKE_CLI_MCP_EXIT ?? 0);
    return;
  }
  if ((args[0] === 'auth' || args[0] === 'login') && args[1] === 'status') {
    process.stdout.write(process.env.FAKE_CLI_STATUS_STDOUT ?? '');
    process.stderr.write(process.env.FAKE_CLI_STATUS_STDERR ?? '');
    process.exitCode = Number(process.env.FAKE_CLI_STATUS_EXIT ?? 0);
    return;
  }
  setTimeout(() => {
    if (process.env.FAKE_CLI_FIXTURE) process.stdout.write(readFileSync(process.env.FAKE_CLI_FIXTURE, 'utf8'));
    if (process.env.FAKE_CLI_STDERR) process.stderr.write(process.env.FAKE_CLI_STDERR);
    process.exitCode = Number(process.env.FAKE_CLI_EXIT ?? 0);
  }, Number(process.env.FAKE_CLI_SLEEP_MS ?? 0));
});
