// 공식 CLI(claude · codex · gemini)를 자식 프로세스로 띄워, 사용자가 그 CLI 에 로그인한 구독으로 보낸다.
// API 키 없이 쓰는 길이다. Node 전용이라 이 파일을 직접 가져온다.
// 제공사 정책은 docs/login.md 에 있다. 쓸지 말지는 앱이 정한다.
// 의존: ./cli/*, ./core/*, ./generated/* (변환기 등록은 generated/cli-adapters.ts, generate 가 만든다)

import { catalog } from './generated/catalog.ts';
import { CHAT_SETTINGS } from './generated/settings.ts';
import { ApiError } from './core/errors.ts';
import type { CliSpec } from './core/catalog.ts';
import type { Warning } from './core/types.ts';
import { childEnv, exitError, runJsonLines, runText, spawnError, tempFiles, type CliEvent, type CliRequest, type CliResult, type CliStatus } from './cli/run.ts';
import { cliAdapters } from './generated/cli-adapters.ts';

export type { CliRequest, CliResult, CliStatus, CliEvent };

function getCli(id: string): { spec: CliSpec; adapter: (typeof cliAdapters)[string] } {
  const spec = catalog.cli[id];
  const adapter = cliAdapters[id];
  if (!spec || !adapter) throw new ApiError('unsupported', `없는 CLI: ${id} (있는 것: ${Object.keys(cliAdapters).join(', ')})`);
  return { spec, adapter };
}

const TOOL_SETTINGS = new Set(['tools', 'tool_choice', 'parallel_tool_calls']);

/** 변환기가 싣지 못하는 공통 설정을 빼고 경고를 남긴다 */
function dropUnsupported(req: CliRequest, spec: CliSpec, adapter: (typeof cliAdapters)[string], warnings: Warning[]): void {
  for (const k of CHAT_SETTINGS) {
    const v = (req as unknown as Record<string, unknown>)[k];
    if (v === undefined || adapter.handles.includes(k)) continue;
    const message = TOOL_SETTINGS.has(k) ? 'CLI 는 앱이 정의한 도구를 받지 않음' : k === 'effort' && spec.effort === null ? `${spec.name} 는 추론 강도를 바꿀 길이 없음` : `${spec.name} 로는 보낼 수 없는 설정`;
    warnings.push({ code: 'dropped', param: k, message, from: v });
  }
}

/** 앱이 취소했으면 fetch 처럼 취소 사유를 그대로 던진다 */
function throwIfCancelled(req: CliRequest): void {
  if (req.signal?.aborted) throw req.signal.reason ?? new ApiError('network', '취소됨');
}

async function* run(id: string, req: CliRequest, stream: boolean): AsyncGenerator<CliEvent> {
  const { spec, adapter } = getCli(id);
  const warnings: Warning[] = [];
  dropUnsupported(req, spec, adapter, warnings);
  // 이미 취소됐으면 아무것도 띄우지 않는다
  throwIfCancelled(req);
  const files = tempFiles();
  let exited: Promise<unknown> | undefined;
  try {
    let inv = adapter.invoke(req, { spec, stream, warnings, tmp: files.tmp });
    const blocked = warnings.filter((w) => w.code === 'dropped' || w.code === 'lowered');
    if (req.strict && blocked.length) throw new ApiError('unsupported', blocked.map((w) => `${w.param}: ${w.message}`).join('; '));
    const command = req.command ?? spec.command;
    const cwd = req.cwd ?? files.workDir();
    if (adapter.prepare) {
      try {
        inv = await adapter.prepare(req, inv, { spec, command, env: childEnv(spec, req, inv), cwd, signal: req.signal });
      } catch (e) {
        throwIfCancelled(req);
        throw e;
      }
      throwIfCancelled(req);
    }
    const { lines, exit } = runJsonLines({ command, args: inv.args, env: childEnv(spec, req, inv), stdin: inv.stdin, cwd, signal: req.signal, timeout_ms: req.timeout_ms });
    exited = exit;
    let done = false;
    for await (const ev of adapter.parse(lines, { req, stream, warnings, exit })) {
      if (ev.type === 'done') done = true;
      yield ev;
    }
    if (done) return;
    const x = await exit;
    throwIfCancelled(req);
    throw spawnError(x, spec, command) ?? exitError(x, spec.name, x.code === null ? undefined : adapter.exitKind?.(x.code));
  } finally {
    // 결과 뒤에도 CLI 가 잠시(세션 저장) 돌 수 있어, 임시 폴더는 프로세스가 끝난 뒤 지운다
    if (exited) void exited.then(files.clean, files.clean);
    else files.clean();
  }
}

/** 글자가 오는 대로 받기. 마지막 이벤트는 done (결과 전체 + session_id). codex 는 답이 한 번에 온다 */
export function cliStream(id: string, req: CliRequest): AsyncIterable<CliEvent> {
  return run(id, req, true);
}

/** 한 번에 받기 */
export async function cliChat(id: string, req: CliRequest): Promise<CliResult> {
  for await (const ev of run(id, req, false)) if (ev.type === 'done') return ev.result;
  throw new ApiError('server', `${id}: 결과 없이 끝남`);
}

/** 설치·판·로그인 상태. 모델을 부르지 않는다(무료). auth 는 cliChat 과 같은 뜻 */
export async function cliStatus(id: string, opts: { command?: string; auth?: CliRequest['auth'] } = {}): Promise<CliStatus> {
  const { spec, adapter } = getCli(id);
  const command = opts.command ?? spec.command;
  const env = childEnv(spec, { messages: [], auth: opts.auth }, { args: [] });
  const v = await runText(command, ['--version'], env);
  if (v.error) return { id, installed: false, detail: `설치: ${spec.install}` };
  const version = /\d+\.\d+\.\d+/.exec(`${v.stdout} ${v.stderr}`)?.[0];
  if (!spec.status || !adapter.status) return { id, installed: true, version, detail: '로그인 확인 명령 없음' };
  return { id, installed: true, version, ...adapter.status(await runText(command, spec.status.args, env)) };
}
