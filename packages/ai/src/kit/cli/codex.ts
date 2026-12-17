// Codex CLI (`codex exec --json`) — 사용자가 codex 에 로그인한 ChatGPT 요금제로 보낸다.
// 답은 글자 단위로 오지 않고 item.completed 로 한 번에 온다.
// 출처: https://learn.chatgpt.com/docs/non-interactive-mode , codex-rs/exec/src/exec_events.rs
// 의존: ./run.ts, ../core/*

import { ApiError } from '../core/errors.ts';
import type { Usage } from '../core/types.ts';
import { chatOnly, flatten, kindFromText, outputSchema, result, runText, spawnError, type CliAdapter, type CliEvent, type CliRequest } from './run.ts';

// 대화만 할 때 끄는 기능. 이름은 `codex features list` (0.177.3) 에서 확인. 모르는 이름은 CLI 가 거부할 수 있다
const TOOL_FEATURES = ['shell_tool', 'unified_exec', 'view_image', 'image_generation', 'apps', 'plugins', 'browser_use', 'multi_agent'];

/** -c 값은 TOML 로 읽힌다. JSON 문자열은 TOML 기본 문자열로도 맞다 */
const toml = (v: string) => JSON.stringify(v);

/** -c 로 끌 수 있는 MCP 서버 이름 (TOML 맨 키). 다른 모양이면 끌 수 없으니 실행하지 않는다 */
const MCP_NAME = /^[A-Za-z0-9_-]+$/;

/** 앱이 extra_args 로 직접 붙인 MCP 서버 (-c mcp_servers.<이름>.…) */
function attachedServers(req: CliRequest): Set<string> {
  const names = new Set<string>();
  for (const a of req.extra_args ?? []) {
    const m = /^mcp_servers\.([A-Za-z0-9_-]+)\./.exec(a);
    if (m) names.add(m[1]!);
  }
  return names;
}

const mcpCheckFailed = (detail: string) => new ApiError('unsupported', `codex 의 MCP 서버를 끌 수 없어 실행하지 않음: ${detail}`, { code: 'cli_mcp_check_failed' });

export const adapter: CliAdapter = {
  id: 'codex',
  handles: ['effort', 'reasoning_summary', 'response_format'],

  invoke(req, { warnings, tmp }) {
    const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '-c', 'approval_policy="never"'];
    if (chatOnly(req)) {
      for (const f of TOOL_FEATURES) args.push('--disable', f);
      args.push('-c', 'web_search="disabled"');
    }
    if (req.model) args.push('-m', req.model);
    // 단계 이름은 모델마다 달라 CLI 에 맡긴다 (none·minimal 은 모델이 받을 때만 됨)
    if (req.effort) args.push('-c', `model_reasoning_effort=${toml(req.effort)}`);
    if (req.reasoning_summary !== undefined) args.push('-c', `model_reasoning_summary=${toml(req.reasoning_summary ? 'auto' : 'none')}`);
    if (req.system) args.push('-c', `developer_instructions=${toml(req.system)}`);
    if (req.persist === false) args.push('--ephemeral');
    const schema = outputSchema(req, warnings);
    if (schema) args.push('--output-schema', tmp('schema.json', JSON.stringify(schema)));

    const turn = flatten(req, warnings);
    turn.images.forEach((im, i) => {
      if (im.data) args.push('-i', tmp(`image-${i}.${(im.media_type ?? 'image/png').split('/')[1] ?? 'png'}`, Buffer.from(im.data, 'base64')));
      else warnings.push({ code: 'dropped', param: 'messages', message: 'codex 는 파일 이미지만 받아 주소(url) 이미지를 뺌. data(base64)로 주기' });
    });
    args.push(...(req.extra_args ?? []));
    // 프롬프트는 stdin('-'). resume 은 옵션 뒤에 온다
    if (req.session_id) args.push('resume', req.session_id);
    args.push('-');
    return { args, stdin: turn.text };
  },

  async *parse(lines, { req, warnings }): AsyncGenerator<CliEvent> {
    let session_id: string | undefined = req.session_id;
    let model = req.model;
    let text = '';
    let reasoning = '';
    for await (const e of lines as AsyncIterable<any>) {
      if (e.type === 'thread.started') session_id = e.thread_id ?? session_id;
      else if (e.type === 'item.completed') {
        const it = e.item ?? {};
        if (it.type === 'agent_message' && typeof it.text === 'string') {
          text += it.text;
          yield { type: 'text', text: it.text };
        } else if (it.type === 'reasoning' && it.text) {
          reasoning += it.text;
          yield { type: 'reasoning', text: it.text };
        } else if (it.type === 'error') {
          const m = /model rerouted: \S+ -> (\S+)/.exec(it.message ?? '');
          if (m) model = m[1];
        }
      } else if (e.type === 'turn.completed') {
        const u = e.usage ?? {};
        const usage: Usage = {
          input_tokens: u.input_tokens,
          output_tokens: u.output_tokens,
          reasoning_tokens: u.reasoning_output_tokens,
          cache_read_tokens: u.cached_input_tokens,
          cache_write_tokens: u.cache_write_input_tokens,
        };
        yield { type: 'done', result: result({ text, reasoning, finish: 'completed', usage, model, session_id, warnings, raw: e }) };
        return;
      } else if (e.type === 'turn.failed' || e.type === 'error') {
        const msg = e.error?.message ?? e.message ?? 'codex 오류';
        throw new ApiError(kindFromText(msg), msg, { code: e.type, raw: e });
      }
    }
  },

  /**
   * 대화만 할 때(내장 도구 끔) 사람이 codex 에 등록해 둔 MCP 서버를 이번 실행에서 모두 끈다(앱이 붙인 것만 남김).
   * -c mcp_servers={} 는 설정 층이 깊이 합쳐져 사용자 서버를 지우지 못하고, 이름마다 enabled=false 는 끈다(0.178.0 확인).
   * approval_policy="never" 라서 켜 둔 서버(예: 메일 발송 도구)가 묻지 않고 불릴 수 있다. 목록을 못 읽거나 끌 수 없는
   * 이름이면 실행하지 않는다. 따로 빈 CODEX_HOME 을 쓰지 않는 까닭: 그 사람의 로그인(키체인)과 이어가기 세션이 사라진다.
   */
  async prepare(req, inv, { spec, command, env, cwd, signal }) {
    if (!chatOnly(req)) return inv;
    const out = await runText(command, ['mcp', 'list', '--json'], env, 15_000, { cwd, signal });
    if (out.error) throw spawnError({ ...out, signal: null, other: [] }, spec, command)!;
    if (out.code !== 0) throw mcpCheckFailed(`mcp list 종료 코드 ${out.code ?? (out.timed_out ? '시간 초과' : '없음')} ${out.stderr.trim().slice(-300)}`.trim());
    let listed: unknown;
    try {
      listed = JSON.parse(out.stdout.trim() || 'null');
    } catch {
      throw mcpCheckFailed('mcp list --json 출력이 JSON 이 아님');
    }
    if (!Array.isArray(listed)) throw mcpCheckFailed('mcp list --json 출력이 목록이 아님');
    const ours = attachedServers(req);
    const off: string[] = [];
    for (const s of listed) {
      const name = (s as { name?: unknown } | null)?.name;
      if (typeof name !== 'string' || !MCP_NAME.test(name)) throw mcpCheckFailed(`끌 수 없는 서버 이름 ${JSON.stringify(name)}`);
      if (!ours.has(name)) off.push('-c', `mcp_servers.${name}.enabled=false`);
    }
    // -c 는 exec 의 옵션: 'exec' 바로 뒤에 넣어 resume·프롬프트('-')보다 앞에 둔다
    return off.length ? { ...inv, args: [inv.args[0]!, ...off, ...inv.args.slice(1)] } : inv;
  },

  status(out) {
    // 결과가 stderr 에 글로 나온다: "Logged in using ChatGPT" / "API key configured - sk-…" / "Not logged in"
    const t = `${out.stderr}\n${out.stdout}`.trim();
    if (/not logged in/i.test(t)) return { logged_in: false, detail: t };
    if (/chatgpt/i.test(t)) return { logged_in: true, method: 'subscription', detail: t };
    if (/api key/i.test(t)) return { logged_in: true, method: 'api_key', detail: t.replace(/sk-[\w-]+/g, 'sk-…') };
    return { logged_in: out.code === 0, detail: t };
  },
};
