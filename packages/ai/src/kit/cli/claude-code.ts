// Claude Code CLI (`claude -p`) — 사용자가 claude 에 로그인한 구독으로 보낸다.
// 입력·출력 모두 stream-json: stdin 에 user 메시지 한 줄, stdout 에 이벤트 줄.
// 출처: https://code.claude.com/docs/en/headless , https://code.claude.com/docs/en/cli-reference
// 의존: ./run.ts, ../core/*

import { ApiError, type ErrorKind } from '../core/errors.ts';
import { lowerEffort } from '../core/catalog.ts';
import type { Json, Usage } from '../core/types.ts';
import { chatOnly, flatten, kindFromText, outputSchema, result, type CliAdapter, type CliEvent } from './run.ts';

// assistant 메시지의 error 값 → 종류 (SDK 타입 정의)
const ERROR_KIND: Record<string, ErrorKind> = {
  authentication_failed: 'auth',
  oauth_org_not_allowed: 'permission',
  account_on_hold: 'permission',
  billing_error: 'billing',
  rate_limit: 'rate_limit',
  overloaded: 'overloaded',
  invalid_request: 'invalid_request',
  model_not_found: 'not_found',
  server_error: 'server',
};

/** resetsAt 이 초인지 밀리초인지 문서에 없어 크기로 가른다 */
function resetMs(at: unknown): number | undefined {
  if (typeof at !== 'number') return undefined;
  return Math.max(0, (at > 1e12 ? at : at * 1000) - Date.now());
}

function usageOf(u: any): Usage | undefined {
  if (!u) return undefined;
  return {
    input_tokens: u.input_tokens,
    output_tokens: u.output_tokens,
    reasoning_tokens: u.output_tokens_details?.thinking_tokens,
    cache_read_tokens: u.cache_read_input_tokens,
    cache_write_tokens: u.cache_creation_input_tokens,
  };
}

export const adapter: CliAdapter = {
  id: 'claude-code',
  handles: ['effort', 'max_output_tokens', 'response_format'],

  invoke(req, { spec, stream, warnings }) {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
    const env: Record<string, string> = { CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '1' };
    if (stream) args.push('--include-partial-messages');
    if (chatOnly(req)) args.push('--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--safe-mode');
    if (req.model) args.push('--model', req.model);
    if (req.system) args.push('--system-prompt', req.system);
    if (req.session_id) args.push('--resume', req.session_id);
    if (req.persist === false) args.push('--no-session-persistence');

    if (req.effort) {
      const levels = spec.effort ?? [];
      const to = lowerEffort(req.effort, levels);
      if (to && to !== req.effort) warnings.push({ code: 'lowered', param: 'effort', message: `claude --effort 는 ${levels.join('·')} 만 받아 ${to} 로 보냄`, from: req.effort, to });
      if (to) args.push('--effort', to);
    }
    if (req.max_output_tokens) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(req.max_output_tokens);
    const schema = outputSchema(req, warnings);
    if (schema) args.push('--json-schema', JSON.stringify(schema));

    const turn = flatten(req, warnings);
    const content: Json[] = turn.images.map((im) => ({
      type: 'image',
      source: im.data ? { type: 'base64', media_type: im.media_type ?? 'image/png', data: im.data } : { type: 'url', url: im.url },
    }));
    content.push({ type: 'text', text: turn.text });
    const line = { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
    return { args: [...args, ...(req.extra_args ?? [])], env, stdin: `${JSON.stringify(line)}\n` };
  },

  async *parse(lines, { req, warnings }): AsyncGenerator<CliEvent> {
    let session_id: string | undefined;
    let model = req.model;
    let text = '';
    let reasoning = '';
    let sawDelta = false;
    let limit: any;
    let lastError: { kind: ErrorKind; message: string } | undefined;

    for await (const e of lines as AsyncIterable<any>) {
      if (e.session_id) session_id = e.session_id;
      if (e.type === 'system' && e.subtype === 'init') model = e.model ?? model;
      else if (e.type === 'stream_event') {
        const d = e.event?.delta;
        if (e.event?.type !== 'content_block_delta' || !d) continue;
        if (d.type === 'text_delta' && d.text) {
          sawDelta = true;
          text += d.text;
          yield { type: 'text', text: d.text };
        } else if (d.type === 'thinking_delta' && d.thinking) {
          reasoning += d.thinking;
          yield { type: 'reasoning', text: d.thinking };
        }
      } else if (e.type === 'assistant') {
        if (e.error && ERROR_KIND[e.error]) lastError = { kind: ERROR_KIND[e.error]!, message: e.error };
        if (sawDelta) continue; // 델타로 이미 보냄
        for (const b of e.message?.content ?? []) {
          if (b.type === 'text' && b.text) {
            text += b.text;
            yield { type: 'text', text: b.text };
          } else if (b.type === 'thinking' && b.thinking) {
            reasoning += b.thinking;
            yield { type: 'reasoning', text: b.thinking };
          }
        }
      } else if (e.type === 'rate_limit_event' && e.rate_limit_info?.status === 'rejected') limit = e.rate_limit_info;
      else if (e.type === 'result') {
        if (e.is_error || e.subtype !== 'success') {
          const msg = [e.result, ...(e.errors ?? []), e.startup_failure_reason].filter((v) => typeof v === 'string' && v).join('\n') || e.subtype;
          const kind: ErrorKind = limit ? (limit.errorCode === 'credits_required' ? 'billing' : 'rate_limit') : (lastError?.kind ?? kindFromText(msg));
          throw new ApiError(kind, msg, { code: e.subtype, retry_after_ms: resetMs(limit?.resetsAt), raw: e });
        }
        const structured = e.structured_output;
        const final = structured !== undefined ? JSON.stringify(structured) : typeof e.result === 'string' ? e.result : text;
        yield {
          type: 'done',
          result: result({ text: final, reasoning, finish: e.stop_reason ?? 'end_turn', usage: usageOf(e.usage), model, session_id, cost_usd: e.total_cost_usd, warnings, raw: e }),
        };
        return;
      }
    }
    // result 없이 끝남 → cli.ts 가 종료 코드·stderr 로 오류를 만든다
  },

  status(out) {
    let j: any;
    try {
      j = JSON.parse(out.stdout);
    } catch {
      return { logged_in: out.code === 0, detail: (out.stdout || out.stderr).trim() };
    }
    const method = j.authMethod === 'claude.ai' || j.authMethod === 'oauth_token' ? 'subscription' : j.authMethod === 'api_key' || j.authMethod === 'api_key_helper' ? 'api_key' : j.authMethod;
    return { logged_in: Boolean(j.loggedIn), method, plan: j.planTier ?? j.subscriptionType, raw: j };
  },
};
