// OpenAI Chat Completions 변환기. OpenAI 호환 제공사도 이것을 쓰고, 차이는 제공사 카드의 compat 으로 맞춘다.
// 공통 설정(온도, 최대 토큰, effort 등)은 request.ts 가 spec 의 map 으로 이미 넣었다. 여기서는 구조만 채운다.
// 의존: ../../core/types.ts, ../../core/errors.ts, ../../core/merge.ts

import { ApiError, kindFromCode } from '../../core/errors.ts';
import { parseArgs, type Json } from '../../core/merge.ts';
import type { ChatAdapter, ChatEvent, ChatResult, ContentPart, FinishReason, Message, Prepared, ToolCall, Usage } from '../../core/types.ts';

const FINISH: Record<string, FinishReason> = { stop: 'stop', length: 'length', tool_calls: 'tool_calls', function_call: 'tool_calls', content_filter: 'content_filter' };

function imageUrl(p: Extract<ContentPart, { type: 'image' }>): string {
  return p.url ?? `data:${p.media_type ?? 'image/png'};base64,${p.data}`;
}

function toWire(messages: Message[], system: string | undefined, systemRole: string): Json[] {
  const out: Json[] = system ? [{ role: systemRole, content: system }] : [];
  for (const m of messages) {
    if (typeof m.content === 'string') {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    if (m.role === 'assistant') {
      const text = m.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('');
      const calls = m.content.filter((p) => p.type === 'tool_call').map((p) => {
        const c = p as Extract<ContentPart, { type: 'tool_call' }>;
        return { id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } };
      });
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // user: 도구 결과는 role=tool 메시지로 먼저 보낸다
    for (const p of m.content) if (p.type === 'tool_result') out.push({ role: 'tool', tool_call_id: p.tool_call_id, content: p.content });
    const parts = m.content.flatMap((p): Json[] =>
      p.type === 'text' ? [{ type: 'text', text: p.text }] : p.type === 'image' ? [{ type: 'image_url', image_url: { url: imageUrl(p) } }] : [],
    );
    if (parts.length) out.push({ role: 'user', content: parts });
  }
  return out;
}

function usageOf(u: any): Usage | undefined {
  if (!u) return undefined;
  return {
    input_tokens: u.prompt_tokens,
    output_tokens: u.completion_tokens,
    reasoning_tokens: u.completion_tokens_details?.reasoning_tokens,
    cache_read_tokens: u.prompt_tokens_details?.cached_tokens,
  };
}

function result(p: Prepared, text: string, reasoning: string, calls: ToolCall[], finishRaw: string | undefined, usage: Usage | undefined, raw: unknown, id?: string, model?: string): ChatResult {
  const parts: ContentPart[] = [];
  if (reasoning) parts.push({ type: 'reasoning', text: reasoning });
  if (text) parts.push({ type: 'text', text });
  for (const c of calls) parts.push({ type: 'tool_call', id: c.id, name: c.name, arguments: c.arguments });
  return {
    text,
    ...(reasoning ? { reasoning } : {}),
    tool_calls: calls,
    finish_reason: (finishRaw && FINISH[finishRaw]) || (calls.length ? 'tool_calls' : finishRaw ? 'other' : 'stop'),
    finish_reason_raw: finishRaw,
    usage,
    message: { role: 'assistant', content: parts },
    id,
    model,
    warnings: p.warnings,
    raw,
  };
}

export const adapter: ChatAdapter = {
  id: 'openai-chat',

  build(p) {
    const { req, body } = p;
    const compat = p.entry.compat ?? {};
    body.model = req.model;
    body.messages = toWire(req.messages, req.system, compat.developer_role ? 'developer' : 'system');
    if (req.tools?.length)
      body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.parameters, ...(t.strict !== undefined ? { strict: t.strict } : {}) } }));
    if (req.tool_choice !== undefined) body.tool_choice = typeof req.tool_choice === 'string' ? req.tool_choice : { type: 'function', function: { name: req.tool_choice.name } };
    const rf = req.response_format;
    if (rf) body.response_format = rf.type === 'json_schema' ? { type: 'json_schema', json_schema: { name: rf.name ?? 'response', schema: rf.schema, ...(rf.strict !== undefined ? { strict: rf.strict } : {}) } } : { type: rf.type };
    if (compat.max_tokens_field === 'max_tokens' && body.max_completion_tokens !== undefined) {
      body.max_tokens = body.max_completion_tokens;
      delete body.max_completion_tokens;
    }
    if (p.stream && compat.stream_usage_option === false) delete body.stream_options;
  },

  parse(json, p) {
    const choice = json?.choices?.[0];
    const msg = choice?.message ?? {};
    const field = p.entry.compat?.reasoning_field;
    const calls: ToolCall[] = (msg.tool_calls ?? []).map((c: any) => ({ id: c.id, name: c.function?.name, ...parseArgs(c.function?.arguments) }));
    const text = typeof msg.content === 'string' ? msg.content : '';
    const finish = msg.refusal && !text ? 'refusal' : choice?.finish_reason;
    const r = result(p, text || msg.refusal || '', (field && msg[field]) || '', calls, finish, usageOf(json?.usage), json, json?.id, json?.model);
    if (finish === 'refusal') r.finish_reason = 'refusal';
    return r;
  },

  async *parseStream(events, p): AsyncIterable<ChatEvent> {
    const field = p.entry.compat?.reasoning_field;
    let text = '';
    let reasoning = '';
    let finish: string | undefined;
    let usage: Usage | undefined;
    let id: string | undefined;
    let model: string | undefined;
    const pending = new Map<number, { id: string; name: string; args: string }>();
    for await (const ev of events) {
      if (ev.data === '[DONE]') break;
      const chunk = JSON.parse(ev.data);
      if (chunk.error) throw new ApiError(kindFromCode(chunk.error.code ?? chunk.error.type), chunk.error.message ?? 'stream error', { code: chunk.error.code ?? chunk.error.type, raw: chunk });
      id ??= chunk.id;
      model ??= chunk.model;
      if (chunk.usage) usage = usageOf(chunk.usage);
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const d = choice.delta ?? {};
      if (typeof d.content === 'string' && d.content) {
        text += d.content;
        yield { type: 'text', text: d.content };
      }
      if (field && typeof d[field] === 'string' && d[field]) {
        reasoning += d[field];
        yield { type: 'reasoning', text: d[field] };
      }
      for (const tc of d.tool_calls ?? []) {
        const cur = pending.get(tc.index) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        pending.set(tc.index, cur);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    const calls: ToolCall[] = [...pending.entries()].sort(([a], [b]) => a - b).map(([, c]) => ({ id: c.id, name: c.name, ...parseArgs(c.args) }));
    for (const call of calls) yield { type: 'tool_call', call };
    yield { type: 'done', result: result(p, text, reasoning, calls, finish, usage, undefined, id, model) };
  },

  parseModels(json) {
    const data: any[] = json?.data ?? [];
    return { models: data.map((m) => ({ id: m.id, created: m.created ? new Date(m.created * 1000).toISOString() : undefined, raw: m })) };
  },
};
