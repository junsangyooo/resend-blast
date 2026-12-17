// Anthropic Messages 변환기.
// 공통 설정과 추론 설정(output_config.effort, thinking 등)은 request.ts 가 spec 의 map 과 모델 카드로 이미 넣었다.
// 여기서는 구조(메시지·도구)를 채우고 max_tokens 필수 규칙을 맞춘다.
// 의존: ../../core/types.ts, ../../core/errors.ts, ../../core/merge.ts

import { ApiError, kindFromCode } from '../../core/errors.ts';
import { isPlainObject, parseArgs, type Json } from '../../core/merge.ts';
import type { ChatAdapter, ChatEvent, ChatResult, ContentPart, FinishReason, Message, Prepared, ToolCall, Usage } from '../../core/types.ts';

/** max_tokens 를 안 줬을 때 쓸 값의 상한. 모델 최대 출력이 이보다 크면 이 값을 쓴다 */
export const DEFAULT_MAX_TOKENS_CAP = 32_000;
/** 모델 카드가 없을 때 쓸 max_tokens */
export const DEFAULT_MAX_TOKENS = 8_192;

const ID = 'anthropic-messages';
const FINISH: Record<string, FinishReason> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  max_tokens: 'length',
  model_context_window_exceeded: 'length',
  tool_use: 'tool_calls',
  refusal: 'refusal',
};

function partToWire(p: ContentPart): Json | undefined {
  switch (p.type) {
    case 'text':
      return { type: 'text', text: p.text };
    case 'image':
      return { type: 'image', source: p.url ? { type: 'url', url: p.url } : { type: 'base64', media_type: p.media_type ?? 'image/png', data: p.data } };
    case 'tool_call':
      return { type: 'tool_use', id: p.id, name: p.name, input: p.arguments };
    case 'tool_result':
      return { type: 'tool_result', tool_use_id: p.tool_call_id, content: p.content, ...(p.is_error ? { is_error: true } : {}) };
    case 'reasoning':
      // 서명 있는 원본 블록만 돌려보낼 수 있다. 다른 방식에서 온 추론은 뺀다
      return p.protocol === ID && p.item ? p.item : undefined;
  }
}

function toWire(messages: Message[]): Json[] {
  return messages.map((m) => ({
    role: m.role,
    content: typeof m.content === 'string' ? m.content : m.content.map(partToWire).filter((x): x is Json => !!x),
  }));
}

function usageOf(u: any): Usage | undefined {
  if (!u) return undefined;
  return {
    input_tokens: u.input_tokens,
    output_tokens: u.output_tokens,
    cache_read_tokens: u.cache_read_input_tokens,
    cache_write_tokens: u.cache_creation_input_tokens,
  };
}

/** 응답 content 블록들 → 공통 결과 */
function fromBlocks(blocks: any[], p: Prepared, stopReason: string | undefined, usage: Usage | undefined, raw: unknown, id?: string, model?: string): ChatResult {
  const parts: ContentPart[] = [];
  const calls: ToolCall[] = [];
  let text = '';
  let reasoning = '';
  for (const b of blocks) {
    if (b.type === 'text') {
      text += b.text;
      parts.push({ type: 'text', text: b.text });
    } else if (b.type === 'thinking') {
      reasoning += b.thinking ?? '';
      parts.push({ type: 'reasoning', text: b.thinking ?? '', protocol: ID, item: { type: 'thinking', thinking: b.thinking ?? '', signature: b.signature } });
    } else if (b.type === 'redacted_thinking') {
      parts.push({ type: 'reasoning', text: '', protocol: ID, item: { type: 'redacted_thinking', data: b.data } });
    } else if (b.type === 'tool_use') {
      const call: ToolCall = { id: b.id, name: b.name, arguments: isPlainObject(b.input) ? b.input : {} };
      calls.push(call);
      parts.push({ type: 'tool_call', id: b.id, name: b.name, arguments: call.arguments });
    }
  }
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    tool_calls: calls,
    finish_reason: (stopReason && FINISH[stopReason]) || (stopReason ? 'other' : 'stop'),
    finish_reason_raw: stopReason,
    usage,
    message: { role: 'assistant', content: parts },
    id,
    model,
    warnings: p.warnings,
    raw,
  };
}

export const adapter: ChatAdapter = {
  id: ID,

  build(p) {
    const { req, body, card } = p;
    body.model = req.model;
    if (req.system) body.system = req.system;
    body.messages = toWire(req.messages);

    if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, ...(t.description ? { description: t.description } : {}), input_schema: t.parameters, ...(t.strict !== undefined ? { strict: t.strict } : {}) }));
    if (req.tool_choice !== undefined) {
      const tc = req.tool_choice;
      const wire = tc === 'auto' ? { type: 'auto' } : tc === 'none' ? { type: 'none' } : tc === 'required' ? { type: 'any' } : { type: 'tool', name: tc.name };
      body.tool_choice = { ...(isPlainObject(body.tool_choice) ? body.tool_choice : {}), ...wire };
    }
    // parallel_tool_calls 만 줬으면 tool_choice.type 이 비어 있다
    if (isPlainObject(body.tool_choice) && !body.tool_choice.type) body.tool_choice.type = 'auto';

    const rf = req.response_format;
    if (rf?.type === 'json_schema') body.output_config = { ...(isPlainObject(body.output_config) ? body.output_config : {}), format: { type: 'json_schema', schema: rf.schema } };
    else if (rf?.type === 'json_object') p.warnings.push({ code: 'dropped', param: 'response_format', message: 'Anthropic 은 json_object 가 없다. json_schema 를 쓸 것' });

    // max_tokens 는 필수이고, 생각 예산보다 커야 한다
    const limit = card?.limits.output;
    if (body.max_tokens === undefined) body.max_tokens = limit ? Math.min(limit, DEFAULT_MAX_TOKENS_CAP) : DEFAULT_MAX_TOKENS;
    const budget = isPlainObject(body.thinking) ? (body.thinking.budget_tokens as number | undefined) : undefined;
    if (budget !== undefined && (body.max_tokens as number) <= budget) {
      const to = limit ? Math.min(budget + DEFAULT_MAX_TOKENS, limit) : budget + DEFAULT_MAX_TOKENS;
      p.warnings.push({ code: 'adjusted', param: 'max_output_tokens', message: '생각 예산보다 커야 해서 올림', from: body.max_tokens, to });
      body.max_tokens = to;
    }
  },

  parse(json, p) {
    return fromBlocks(json?.content ?? [], p, json?.stop_reason, usageOf(json?.usage), json, json?.id, json?.model);
  },

  async *parseStream(events, p): AsyncIterable<ChatEvent> {
    const blocks: any[] = [];
    const jsonText = new Map<number, string>();
    let stopReason: string | undefined;
    let usage: Usage | undefined;
    let id: string | undefined;
    let model: string | undefined;
    for await (const ev of events) {
      const d = JSON.parse(ev.data);
      switch (d.type) {
        case 'message_start':
          id = d.message?.id;
          model = d.message?.model;
          usage = usageOf(d.message?.usage);
          break;
        case 'content_block_start':
          blocks[d.index] = { ...d.content_block };
          if (d.content_block?.type === 'tool_use') jsonText.set(d.index, '');
          break;
        case 'content_block_delta': {
          const b = blocks[d.index];
          const delta = d.delta ?? {};
          if (!b) break;
          if (delta.type === 'text_delta') {
            b.text = (b.text ?? '') + delta.text;
            yield { type: 'text', text: delta.text };
          } else if (delta.type === 'thinking_delta') {
            b.thinking = (b.thinking ?? '') + delta.thinking;
            yield { type: 'reasoning', text: delta.thinking };
          } else if (delta.type === 'signature_delta') {
            b.signature = (b.signature ?? '') + delta.signature;
          } else if (delta.type === 'input_json_delta') {
            jsonText.set(d.index, (jsonText.get(d.index) ?? '') + delta.partial_json);
          }
          break;
        }
        case 'content_block_stop': {
          const b = blocks[d.index];
          if (b?.type === 'tool_use') {
            const args = parseArgs(jsonText.get(d.index));
            b.input = args.arguments;
            yield { type: 'tool_call', call: { id: b.id, name: b.name, ...args } };
          }
          break;
        }
        case 'message_delta':
          stopReason = d.delta?.stop_reason ?? stopReason;
          if (d.usage) usage = { ...usage, ...Object.fromEntries(Object.entries(usageOf(d.usage) ?? {}).filter(([, v]) => v !== undefined)) };
          break;
        case 'error':
          throw new ApiError(kindFromCode(d.error?.type), d.error?.message ?? 'stream error', { code: d.error?.type, raw: d });
      }
    }
    yield { type: 'done', result: fromBlocks(blocks.filter(Boolean), p, stopReason, usage, undefined, id, model) };
  },

  parseModels(json) {
    const data: any[] = json?.data ?? [];
    return {
      models: data.map((m) => ({ id: m.id, name: m.display_name, created: m.created_at, raw: m })),
      next: json?.has_more && json?.last_id ? { after_id: json.last_id } : undefined,
    };
  },
};
