// Fake fetch for offline tests (adapted from the ai-api-request kit's tests/offline/helpers.ts).
export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: any;
}

/** Answers in order (the last one repeats). Every request lands in `calls`. */
export function mockFetch(responses: (() => Response | Promise<Response>)[]): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  let n = 0;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return responses[Math.min(n++, responses.length - 1)]!();
  }) as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = original) };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export const fail = (message = 'connect ECONNREFUSED') => () => Promise.reject(new TypeError(message));

/** An Anthropic Messages answer. */
export const anthropicText = (text: string, usage = { input_tokens: 1000, output_tokens: 200 }) =>
  json({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage });

/** An OpenAI Responses answer. */
export const openaiText = (text: string) =>
  json({
    id: 'resp_1',
    object: 'response',
    status: 'completed',
    model: 'gpt-5.5',
    output: [{ type: 'message', id: 'msg_1', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
    usage: { input_tokens: 500, input_tokens_details: { cached_tokens: 100 }, output_tokens: 50 },
  });
