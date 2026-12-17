// OpenAI Responses 변환기. OpenAI 의 기본 방식이고, GPT-6 계열 도구 호출은 이 방식에서만 된다.
// 대화는 매번 전체를 input 으로 보낸다(store·previous_response_id 는 쓰지 않음, 필요하면 extra_body).
// 응답의 항목(추론·메시지·function_call)은 원본(id, encrypted_content 등)을 보관했다가 다음 요청에 그대로 돌려보낸다.
// 추론 항목은 바로 뒤 항목과 짝이라, 뒤 항목도 원래 id 로 보내야 한다.
// 의존: ../../core/types.ts, ../../core/errors.ts, ../../core/merge.ts

import { ApiError, kindFromCode } from '../../core/errors.ts';
import { parseArgs, setPath, type Json } from '../../core/merge.ts';
import type { ChatAdapter, ChatEvent, ChatResult, ContentPart, FinishReason, Message, Prepared, ToolCall, Usage } from '../../core/types.ts';

const ID = 'openai-responses';
const INCOMPLETE: Record<string, FinishReason> = { max_output_tokens: 'length', content_filter: 'content_filter' };

function toInput(messages: Message[]): Json[] {
  const out: Json[] = [];
  for (const m of messages) {
    if (typeof m.content === 'string') {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    // 순서를 지킨다: 추론 항목은 그 뒤의 function_call 앞에 있어야 한다
    let parts: Json[] = [];
    const flush = () => {
      if (parts.length) out.push({ role: m.role, content: m.role === 'assistant' ? parts.map((p) => p.text).join('') : parts });
      parts = [];
    };
    for (const p of m.content) {
      if ((p.type === 'text' || p.type === 'tool_call' || p.type === 'reasoning') && p.protocol === ID && p.item) {
        flush();
        out.push(p.item);
      } else if (p.type === 'text') parts.push(m.role === 'assistant' ? { text: p.text } : { type: 'input_text', text: p.text });
      else if (p.type === 'image') parts.push({ type: 'input_image', image_url: p.url ?? `data:${p.media_type ?? 'image/png'};base64,${p.data}`, detail: 'auto' });
      else {
        flush();
        if (p.type === 'tool_call') out.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: JSON.stringify(p.arguments) });
        else if (p.type === 'tool_result') out.push({ type: 'function_call_output', call_id: p.tool_call_id, output: p.content });
      }
    }
    flush();
  }
  return out;
}

function usageOf(u: any): Usage | undefined {
  if (!u) return undefined;
  return {
    input_tokens: u.input_tokens,
    output_tokens: u.output_tokens,
    reasoning_tokens: u.output_tokens_details?.reasoning_tokens,
    cache_read_tokens: u.input_tokens_details?.cached_tokens,
  };
}

/** 응답 객체(완료 이벤트의 response 도 같은 모양) → 공통 결과 */
function fromResponse(json: any, p: Prepared): ChatResult {
  const parts: ContentPart[] = [];
  const calls: ToolCall[] = [];
  let text = '';
  let reasoning = '';
  let refused = false;
  for (const item of json?.output ?? []) {
    if (item.type === 'message') {
      let t = '';
      for (const c of item.content ?? []) {
        if (c.type === 'refusal') refused = true;
        t += c.type === 'output_text' ? (c.text ?? '') : c.type === 'refusal' ? (c.refusal ?? '') : '';
      }
      text += t;
      parts.push({ type: 'text', text: t, protocol: ID, item });
    } else if (item.type === 'reasoning') {
      const t = [...(item.summary ?? []), ...(item.content ?? [])].map((s: any) => s.text ?? '').filter(Boolean).join('\n\n');
      reasoning += (reasoning && t ? '\n\n' : '') + t;
      parts.push({ type: 'reasoning', text: t, protocol: ID, item });
    } else if (item.type === 'function_call') {
      const call: ToolCall = { id: item.call_id, name: item.name, ...parseArgs(item.arguments) };
      calls.push(call);
      parts.push({ type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments, protocol: ID, item });
    }
  }
  const why = json?.incomplete_details?.reason;
  const finish: FinishReason = json?.status === 'incomplete' ? (INCOMPLETE[why] ?? 'other') : calls.length ? 'tool_calls' : refused && !parts.some((x) => x.type === 'tool_call') ? 'refusal' : 'stop';
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    tool_calls: calls,
    finish_reason: finish,
    finish_reason_raw: why ?? json?.status,
    usage: usageOf(json?.usage),
    message: { role: 'assistant', content: parts },
    id: json?.id,
    model: json?.model,
    warnings: p.warnings,
    raw: json,
  };
}

export const adapter: ChatAdapter = {
  id: ID,

  build(p) {
    const { req, body } = p;
    body.model = req.model;
    if (req.system) body.instructions = req.system;
    body.input = toInput(req.messages);
    // Responses 는 strict 를 안 주면 true 로 본다. 다른 방식과 같게 '안 주면 false' 로 맞춘다
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: 'function', name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.parameters, strict: t.strict ?? false }));
    if (req.tool_choice !== undefined) body.tool_choice = typeof req.tool_choice === 'string' ? req.tool_choice : { type: 'function', name: req.tool_choice.name };
    const rf = req.response_format;
    if (rf) setPath(body, 'text.format', rf.type === 'json_schema' ? { type: 'json_schema', name: rf.name ?? 'response', schema: rf.schema, ...(rf.strict !== undefined ? { strict: rf.strict } : {}) } : { type: rf.type });
  },

  parse: fromResponse,

  async *parseStream(events, p): AsyncIterable<ChatEvent> {
    const sent = new Set<string>();
    for await (const ev of events) {
      if (ev.data === '[DONE]') break;
      const d = JSON.parse(ev.data);
      switch (d.type) {
        case 'response.output_text.delta':
        case 'response.refusal.delta':
          if (d.delta) yield { type: 'text', text: d.delta };
          break;
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta':
          if (d.delta) yield { type: 'reasoning', text: d.delta };
          break;
        case 'response.output_item.done':
          if (d.item?.type === 'function_call') {
            sent.add(d.item.call_id);
            yield { type: 'tool_call', call: { id: d.item.call_id, name: d.item.name, ...parseArgs(d.item.arguments) } };
          }
          break;
        case 'response.completed':
        case 'response.incomplete': {
          const result = fromResponse(d.response, p);
          result.raw = undefined;
          for (const call of result.tool_calls) if (!sent.has(call.id)) yield { type: 'tool_call', call };
          yield { type: 'done', result };
          return;
        }
        case 'response.failed': {
          const e = d.response?.error;
          throw new ApiError(kindFromCode(e?.code), e?.message ?? 'response failed', { code: e?.code, raw: d });
        }
        case 'error':
          throw new ApiError(kindFromCode(d.code ?? d.error?.code), d.message ?? d.error?.message ?? 'stream error', { code: d.code ?? d.error?.code, raw: d });
      }
    }
    throw new ApiError('network', '스트림이 완료 이벤트 없이 끝남');
  },

  parseModels(json) {
    const data: any[] = json?.data ?? [];
    return { models: data.map((m) => ({ id: m.id, created: m.created ? new Date(m.created * 1000).toISOString() : undefined, raw: m })) };
  },
};
