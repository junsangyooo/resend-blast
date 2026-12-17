// 공식 CLI 를 자식 프로세스로 띄우는 공통 부분: 실행, JSON 줄 읽기, 임시 파일, 대화 펼치기, 오류 분류.
// Node 전용 (node:child_process). 브라우저·엣지 런타임에서는 쓸 수 없다.
// 의존: ../core/*

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError, type ErrorKind } from '../core/errors.ts';
import type { CliSpec } from '../core/catalog.ts';
import type { ChatEvent, ChatRequest, ChatResult, ContentPart, Json, Message, Warning } from '../core/types.ts';

// ───────────────────────── 요청·결과 모양

/** CLI 로 보낼 요청. 공통 설정은 ChatRequest 와 같고, CLI 가 받지 못하는 것은 빼고 warnings 에 남긴다. */
export interface CliRequest extends Omit<ChatRequest, 'model' | 'extra_body' | 'extra_headers' | 'drop_params'> {
  /** 없으면 CLI 기본 모델 */
  model?: string;
  /** 이어갈 세션 (이전 결과의 session_id). 주면 마지막 user 메시지만 보낸다 */
  session_id?: string;
  /** 'none'(기본): 내장 도구(파일·셸·웹 등)를 끄고 대화만 / 'default': CLI 기본 도구를 그대로 둔다 */
  builtin_tools?: 'none' | 'default';
  /** 'subscription'(기본): API 키 환경변수를 지워 구독 로그인을 쓰게 한다 / 'inherit': 환경 그대로 */
  auth?: 'subscription' | 'inherit';
  /** 작업 폴더. 없으면 실행마다 새 빈 폴더(이 사용자만 여는 임시 폴더, 끝나면 지움)라서 프로젝트 설정·지시 파일을 읽지 않는다 */
  cwd?: string;
  /** false 면 세션을 저장하지 않는다(이어가기 불가). 기본 true */
  persist?: boolean;
  /** 실행 파일 경로. 없으면 spec 의 command 를 PATH 에서 찾는다 */
  command?: string;
  /** 키트가 만든 인자 뒤에 붙일 인자 */
  extra_args?: string[];
  /** 자식 프로세스에 더할 환경변수. undefined 값은 지운다. 예: { CLAUDE_CODE_OAUTH_TOKEN: '…' } */
  env?: Record<string, string | undefined>;
  timeout_ms?: number;
}

export interface CliResult extends ChatResult {
  /** 이어가기에 쓸 세션 ID */
  session_id?: string;
  /** CLI 가 계산한 비용 추정 (Claude Code 만). 구독이면 실제 청구액이 아니다 */
  cost_usd?: number;
}

export type CliEvent = Exclude<ChatEvent, { type: 'done' }> | { type: 'done'; result: CliResult };

export interface CliStatus {
  id: string;
  installed: boolean;
  version?: string;
  /** undefined = 확인할 길이 없음 */
  logged_in?: boolean;
  /** 'subscription' | 'api_key' | 그 밖에 CLI 가 준 값 */
  method?: string;
  /** 요금제 (CLI 가 알려 줄 때만) */
  plan?: string;
  detail?: string;
  raw?: unknown;
}

/** 변환기가 만든 실행 계획 */
export interface Invocation {
  args: string[];
  /** 더하거나(문자열) 지울(undefined) 환경변수 */
  env?: Record<string, string | undefined>;
  stdin?: string;
}

/** 변환기가 parse 중에 쓰는 것 */
export interface ParseContext {
  req: CliRequest;
  stream: boolean;
  warnings: Warning[];
  /** 프로세스가 끝나면 풀린다 */
  exit: Promise<Exit>;
}

export interface CliAdapter {
  id: string;
  /** 이 변환기가 직접 싣는 공통 설정. 나머지는 cli.ts 가 빼고 경고를 남긴다 */
  handles: readonly string[];
  /** 요청 → 인자·환경·stdin. tmp(이름, 내용) 은 임시 파일을 쓰고 경로를 돌려준다(끝나면 지움) */
  invoke(req: CliRequest, o: { spec: CliSpec; stream: boolean; warnings: Warning[]; tmp: (name: string, content: string | Uint8Array) => string }): Invocation;
  /** JSON 줄 → 이벤트. 마지막은 done. 실패면 ApiError 를 던진다 */
  parse(lines: AsyncIterable<Json>, ctx: ParseContext): AsyncIterable<CliEvent>;
  /** 종료 코드 → 오류 종류 (CLI 가 정해 둔 코드가 있을 때) */
  exitKind?(code: number): ErrorKind | undefined;
  /** 로그인 상태 명령의 출력 해석 */
  status?(out: { code: number | null; stdout: string; stderr: string }): Pick<CliStatus, 'logged_in' | 'method' | 'plan' | 'detail' | 'raw'>;
  /**
   * 띄우기 직전에 한 번 (선택): 실행과 같은 명령·환경·작업 폴더로 짧은 확인 명령을 돌려 실행 계획을 고친다.
   * 고친 계획을 돌려준다. 실패면 ApiError 를 던지고, 그러면 실행하지 않는다(닫힌 쪽으로 실패).
   */
  prepare?(req: CliRequest, inv: Invocation, ctx: PrepareContext): Promise<Invocation>;
}

/** prepare 가 받는 것: 실행에 쓸 그대로 */
export interface PrepareContext {
  spec: CliSpec;
  command: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  signal?: AbortSignal;
}

// ───────────────────────── 실행

export interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  /** stdout 에서 JSON 이 아니었던 줄 */
  other: string[];
  /** 실행 자체가 안 됨 (ENOENT 등) */
  error?: Error;
  timed_out?: boolean;
  /** 띄우기 전에 이미 취소돼 띄우지 않음 */
  aborted?: boolean;
}

export interface RunOptions {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdin?: string;
  cwd?: string;
  signal?: AbortSignal;
  timeout_ms?: number;
  /** SIGTERM 뒤에도 살아 있으면 SIGKILL 까지 기다릴 시간. 기본 KILL_GRACE_MS */
  kill_grace_ms?: number;
}

/** SIGTERM 을 무시하거나 멈춘 CLI 가 대화를 붙잡지 않게, SIGTERM 뒤 이만큼 기다렸다 SIGKILL */
export const KILL_GRACE_MS = 3000;

interface Launched {
  /** null = 이미 취소돼 띄우지 않음 */
  child: ChildProcessWithoutNullStreams | null;
  exit: Promise<Exit>;
  /** SIGTERM, 그래도 살아 있으면 잠시 뒤 SIGKILL */
  stop: () => void;
}

/** 프로세스를 띄운다: stdin 을 쓰고 닫기, stderr 모으기, 시간 제한, 취소. stdout 은 부르는 쪽이 읽는다 */
function launch(o: RunOptions, other: string[] = []): Launched {
  // 이미 취소됐으면 띄우지 않는다. 도중에 취소된 실행처럼 출력 없이 끝나고, 부르는 쪽이 취소 사유를 던진다
  if (o.signal?.aborted) return { child: null, exit: Promise.resolve({ code: null, signal: null, stderr: '', other, aborted: true }), stop: () => {} };
  const child = spawn(o.command, o.args, { env: o.env, cwd: o.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => child.exitCode === null && child.signalCode === null;
  const stop = () => {
    if (!alive()) return;
    child.kill('SIGTERM');
    killTimer ??= setTimeout(() => {
      if (alive()) child.kill('SIGKILL');
    }, o.kill_grace_ms ?? KILL_GRACE_MS);
    killTimer.unref?.();
  };
  child.stderr.setEncoding('utf8').on('data', (d: string) => {
    if (stderr.length < 64_000) stderr += d;
  });
  const timer = o.timeout_ms ? setTimeout(() => ((timedOut = true), stop()), o.timeout_ms) : undefined;
  const onAbort = () => stop();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  const exit = new Promise<Exit>((resolve) => {
    let error: Error | undefined;
    child.on('error', (e) => (error = e));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      o.signal?.removeEventListener('abort', onAbort);
      resolve({ code, signal, stderr, other, error, timed_out: timedOut });
    });
  });
  child.stdin.on('error', () => {}); // 프로세스가 먼저 끝나면 EPIPE
  child.stdin.end(o.stdin ?? '');
  return { child, exit, stop };
}

/** 프로세스를 띄우고 stdout 의 JSON 줄을 하나씩 준다. 읽기를 멈추면(break) 프로세스를 끝낸다. */
export function runJsonLines(o: RunOptions): { lines: AsyncIterable<Json>; exit: Promise<Exit> } {
  const other: string[] = [];
  const { child, exit, stop } = launch(o, other);

  async function* lines(): AsyncGenerator<Json> {
    if (!child) return;
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        const t = line.trim();
        if (!t) continue;
        let v: unknown;
        try {
          v = JSON.parse(t);
        } catch {
          if (other.length < 200) other.push(t);
          continue;
        }
        if (v && typeof v === 'object' && !Array.isArray(v)) yield v as Json;
      }
    } finally {
      // 읽기를 멈췄는데 아직 돌고 있으면 잠시 기다렸다 끝낸다 (결과 뒤 세션 저장 시간을 준다)
      if (child.exitCode === null && child.signalCode === null) {
        const t = setTimeout(stop, 3000);
        t.unref();
        child.once('close', () => clearTimeout(t));
      }
    }
  }
  return { lines: lines(), exit };
}

/** 짧은 명령(버전·로그인 확인 등)을 돌려 출력 전체를 받는다 */
export async function runText(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeout_ms = 15_000,
  more: { cwd?: string; signal?: AbortSignal } = {},
): Promise<{ code: number | null; stdout: string; stderr: string; error?: Error; timed_out?: boolean; aborted?: boolean }> {
  const { child, exit } = launch({ command, args, env, timeout_ms, ...more });
  let stdout = '';
  child?.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
  const x = await exit;
  return { code: x.code, stdout, stderr: x.stderr, error: x.error, timed_out: x.timed_out, aborted: x.aborted };
}

/** 실행이 안 됐을 때(설치 안 됨 등)의 오류. 없으면 undefined */
export function spawnError(exit: Exit, spec: CliSpec, command: string): ApiError | undefined {
  if (!exit.error) return undefined;
  const notFound = (exit.error as NodeJS.ErrnoException).code === 'ENOENT';
  return new ApiError('unsupported', notFound ? `${command} 를 찾을 수 없음. 설치: ${spec.install}` : `${command} 실행 실패: ${exit.error.message}`, {
    code: notFound ? 'cli_not_installed' : 'cli_spawn_failed',
    raw: exit.error,
  });
}

/**
 * 한 번 실행에 쓰는 임시 폴더 (mkdtemp 라 0700, 이 사용자만 연다). 임시 파일과 빈 작업 폴더가 여기 있고 끝나면 clean().
 * 작업 폴더를 공용 임시 폴더의 늘 같은 경로로 두면 다른 사용자가 먼저 만들어 지시 파일·설정을 심을 수 있다.
 * 카탈로그의 CLI 는 모두 이어가기가 작업 폴더에 묶이지 않아(resume_per_folder false) 실행마다 새 폴더여도 이어간다.
 */
export function tempFiles(): { tmp: (name: string, content: string | Uint8Array) => string; workDir: () => string; clean: () => void } {
  let dir: string | undefined;
  const base = () => (dir ??= mkdtempSync(join(tmpdir(), 'ai-kit-')));
  return {
    tmp(name, content) {
      const p = join(base(), name);
      writeFileSync(p, content, { mode: 0o600 });
      return p;
    },
    /** 빈 작업 폴더. 임시 파일과 따로 둬서 CLI 가 그 파일을 프로젝트 지시로 읽지 않는다 */
    workDir() {
      const d = join(base(), 'work');
      mkdirSync(d, { recursive: true, mode: 0o700 });
      return d;
    },
    /** 지우기. 실패해도(Windows 에서 아직 쓰는 폴더 등) 결과를 망치지 않는다 */
    clean() {
      if (!dir) return;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // 남은 폴더는 OS 임시 폴더 정리에 맡긴다
      }
    },
  };
}

/** 자식 프로세스가 물려받는 환경변수: 실행·언어·임시 폴더·프록시·인증서, Windows 시스템 값, CLI 설정 폴더와 CLI 자신의 로그인 값 */
const PASS_ENV = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LANGUAGE', 'TMPDIR', 'SHELL', 'TERM',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA', 'PROGRAMFILES',
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
]);

/**
 * 자식 프로세스 환경: 지금 환경 중 PASS_ENV·LC_*·이 CLI 의 strip_env 만 + 구독 모드면 strip_env 지우기 + 변환기·앱이 준 것.
 * 앱 자신의 비밀값(접속 비밀번호·세션 키·Worker 토큰 등)은 CLI 에 넘기지 않는다. 이름은 대소문자를 가리지 않고 본다(Windows 의 Path).
 */
export function childEnv(spec: CliSpec, req: CliRequest, inv: Invocation): NodeJS.ProcessEnv {
  const strip = new Set(spec.strip_env.map((k) => k.toUpperCase()));
  const subscription = (req.auth ?? 'subscription') === 'subscription';
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    const name = k.toUpperCase();
    if (v === undefined || !(PASS_ENV.has(name) || name.startsWith('LC_') || strip.has(name))) continue;
    if (subscription && strip.has(name)) continue;
    env[k] = v;
  }
  for (const [k, v] of Object.entries({ ...inv.env, ...req.env })) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

// ───────────────────────── 변환기가 같이 쓰는 요청 해석

/** 기본(builtin_tools 'none'): 내장 도구를 끄고 대화만 */
export const chatOnly = (req: CliRequest): boolean => (req.builtin_tools ?? 'none') === 'none';

/** response_format → CLI 에 줄 JSON 스키마. json_object 는 {"type":"object"} 로 바꾸고 경고 */
export function outputSchema(req: CliRequest, warnings: Warning[]): Json | undefined {
  const rf = req.response_format;
  if (rf?.type === 'json_schema') return rf.schema;
  if (rf?.type !== 'json_object') return undefined;
  warnings.push({ code: 'adjusted', param: 'response_format', message: 'json_object 는 {"type":"object"} 스키마로 보냄' });
  return { type: 'object' };
}

// ───────────────────────── 대화 펼치기

function partText(p: ContentPart): string {
  switch (p.type) {
    case 'text':
      return p.text;
    case 'image':
      return '[이미지]';
    case 'tool_call':
      return `[도구 호출 ${p.name} ${JSON.stringify(p.arguments)}]`;
    case 'tool_result':
      return `[도구 결과 ${p.tool_call_id}${p.is_error ? ' 오류' : ''}]\n${p.content}`;
    case 'reasoning':
      return '';
  }
}

export function messageText(m: Message): string {
  return typeof m.content === 'string' ? m.content : m.content.map(partText).filter(Boolean).join('\n');
}

export interface Turn {
  /** 보낼 글 (이전 대화를 펼쳤으면 그것까지) */
  text: string;
  /** 마지막 user 메시지의 이미지 */
  images: Extract<ContentPart, { type: 'image' }>[];
}

/**
 * CLI 는 이전 대화를 메시지 목록으로 받지 않는다. 그래서:
 * - session_id 가 있으면 마지막 user 메시지만 보낸다(CLI 가 기록을 들고 있음).
 * - 없으면 이전 메시지를 글로 펼쳐 앞에 붙이고 adjusted 경고를 남긴다.
 */
export function flatten(req: CliRequest, warnings: Warning[]): Turn {
  const msgs = req.messages;
  const last = msgs.at(-1);
  if (!last || last.role !== 'user') throw new ApiError('invalid_request', 'CLI 로 보낼 때는 마지막 메시지가 user 여야 함');
  const images = typeof last.content === 'string' ? [] : last.content.filter((p): p is Turn['images'][number] => p.type === 'image');
  const lastText = messageText({ role: 'user', content: typeof last.content === 'string' ? last.content : last.content.filter((p) => p.type !== 'image') });
  const earlier = msgs.slice(0, -1);
  if (req.session_id || !earlier.length) return { text: lastText, images };
  warnings.push({ code: 'adjusted', param: 'messages', message: `CLI 는 이전 대화를 받지 않아 ${earlier.length}개 메시지를 글로 펼쳐 넣음. 이어가려면 결과의 session_id 를 쓰기` });
  const history = earlier.map((m) => `<${m.role}>\n${messageText(m)}\n</${m.role}>`).join('\n');
  return { text: `<previous_conversation>\n${history}\n</previous_conversation>\n\n${lastText}`, images };
}

// ───────────────────────── 결과

/** 이벤트를 모아 결과를 만든다 */
export function result(o: { text: string; reasoning?: string; finish?: string; usage?: ChatResult['usage']; model?: string; session_id?: string; cost_usd?: number; warnings: Warning[]; raw: unknown }): CliResult {
  const finish_reason: ChatResult['finish_reason'] =
    !o.finish || /end_turn|stop|success|completed/.test(o.finish) ? 'stop' : /max_tokens|length/.test(o.finish) ? 'length' : /refusal/.test(o.finish) ? 'refusal' : 'other';
  const content: ContentPart[] = [];
  if (o.reasoning) content.push({ type: 'reasoning', text: o.reasoning });
  content.push({ type: 'text', text: o.text });
  return {
    text: o.text,
    reasoning: o.reasoning || undefined,
    tool_calls: [],
    finish_reason,
    finish_reason_raw: o.finish,
    usage: o.usage,
    message: { role: 'assistant', content },
    id: o.session_id,
    model: o.model,
    session_id: o.session_id,
    cost_usd: o.cost_usd,
    warnings: o.warnings,
    raw: o.raw,
  };
}

/** CLI 가 준 오류 글 → 종류. 상태 코드가 없어서 글로 가른다 */
export function kindFromText(text: string): ErrorKind {
  if (/not logged in|\/login|codex login|authenticat|unauthori[sz]ed|invalid api key|auth method/i.test(text)) return 'auth';
  if (/credit|billing|purchase/i.test(text)) return 'billing';
  if (/usage limit|session limit|weekly limit|rate.?limit|resets |quota|too many requests/i.test(text)) return 'rate_limit';
  if (/overload/i.test(text)) return 'overloaded';
  if (/model.*(not found|not exist|not supported|unknown)|unknown model/i.test(text)) return 'not_found';
  if (/timed? ?out/i.test(text)) return 'timeout';
  if (/invalid|unsupported|not supported/i.test(text)) return 'invalid_request';
  return 'server';
}

/** 프로세스가 실패로 끝났는데 변환기가 오류를 못 찾았을 때 */
export function exitError(exit: Exit, name: string, byCode?: ErrorKind): ApiError {
  if (exit.timed_out) return new ApiError('timeout', `${name} 시간 초과`);
  const text = [exit.stderr.trim(), ...exit.other].filter(Boolean).join('\n').slice(-2000) || `${name} 종료 코드 ${exit.code ?? exit.signal}`;
  return new ApiError(byCode ?? kindFromText(text), text, { code: exit.code === null ? undefined : `exit_${exit.code}`, raw: exit });
}
