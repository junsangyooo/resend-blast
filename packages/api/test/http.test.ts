import { describe, expect, it } from 'vitest';
import { ApiError, createHttp, readNdjson, toQuery } from '../src/index.ts';

type Call = { url: string; init: RequestInit };

/** A client over a fake fetch that answers every call with `answer` and records the calls. */
function client(answer: () => Response | Promise<Response>, opts: { token?: string; baseUrl?: string } = {}) {
  const calls: Call[] = [];
  const http = createHttp({
    baseUrl: opts.baseUrl ?? 'https://worker.example.com/',
    token: opts.token,
    headers: { 'User-Agent': 'email-blast/test' },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer();
    }) as typeof fetch,
  });
  return { http, calls };
}

const json = (status: number, body: unknown, statusText = '') =>
  new Response(JSON.stringify(body), { status, statusText, headers: { 'Content-Type': 'application/json' } });

async function caught(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    return e as ApiError;
  }
  throw new Error('expected an ApiError');
}

describe('ApiError from an error answer', () => {
  it('takes code, message and alert from the JSON error body, with the HTTP status', async () => {
    const { http } = client(() => json(502, { error: { code: 'upstream', message: 'Resend refused', alert: 'resend_key_invalid' } }));
    const e = await caught(http.json('/api/send', { body: {} }));
    expect([e.code, e.message, e.status, e.alert]).toEqual(['upstream', 'Resend refused', 502, 'resend_key_invalid']);
    expect(e.name).toBe('ApiError');
  });

  it('keeps the detail of the error body (an edited repeat of a sent mail), null when there is none', async () => {
    const { http } = client(() => json(409, { error: { code: 'already_sent', message: 'already sent', detail: { edited: true } } }));
    const e = await caught(http.json('/api/send', { body: {} }));
    expect([e.code, e.detail]).toEqual(['already_sent', { edited: true }]);
    const { http: plain } = client(() => json(409, { error: { code: 'already_sent', message: 'already sent' } }));
    expect((await caught(plain.json('/api/send', { body: {} }))).detail).toBeNull();
  });

  it('has no alert when the body names none', async () => {
    const { http } = client(() => json(409, { error: { code: 'conflict', message: 'Changed since' } }));
    const e = await caught(http.json('/api/drafts/x', { method: 'PUT', body: {} }));
    expect([e.code, e.status, e.alert]).toEqual(['conflict', 409, null]);
  });

  it('falls back to the status when the body is not JSON (a proxy page, an empty body)', async () => {
    const cases: [number, string][] = [
      [401, 'unauthorized'],
      [403, 'forbidden'],
      [404, 'not_found'],
      [500, 'internal'],
      [503, 'internal'],
    ];
    for (const [status, code] of cases) {
      const { http } = client(() => new Response('<html>Bad gateway</html>', { status, statusText: 'Status text' }));
      const e = await caught(http.json('/api/mailbox'));
      expect([e.code, e.status, e.message, e.alert], String(status)).toEqual([code, status, 'Status text', null]);
    }
  });

  it('falls back to the status when the JSON body is not the error shape', async () => {
    const { http } = client(() => json(404, { message: 'no error key' }, 'Not Found'));
    const e = await caught(http.json('/api/messages/x'));
    expect([e.code, e.status, e.message]).toEqual(['not_found', 404, 'Not Found']);
  });

  it('is `network` with no status when the request gets no answer', async () => {
    const { http } = client(() => Promise.reject(new TypeError('fetch failed')));
    const e = await caught(http.json('/api/mailbox'));
    expect([e.code, e.status, e.message, e.alert]).toEqual(['network', null, 'fetch failed', null]);
  });

  it('streams and blobs throw the same errors', async () => {
    const { http } = client(() => json(429, { error: { code: 'rate_limited', message: 'Slow down', alert: 'ai_rate_limited' } }));
    expect((await caught(http.stream('/host/ai/chat', {}))).alert).toBe('ai_rate_limited');
    expect((await caught(http.blob('/api/messages/x/raw'))).code).toBe('rate_limited');
  });
});

describe('requests', () => {
  it('joins the base URL, sends the token and extra headers, and JSON-encodes a body as POST', async () => {
    const { http, calls } = client(() => json(200, { ok: true }), { token: 'tok' });
    expect(await http.json('/api/labels', { body: { name: 'Work' } })).toEqual({ ok: true });
    const { url, init } = calls[0]!;
    expect(url).toBe('https://worker.example.com/api/labels');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"name":"Work"}');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', 'User-Agent': 'email-blast/test', 'Content-Type': 'application/json' });
  });

  it('GETs without a body and token-less (screens: the host adds the token), and 204 is undefined', async () => {
    const { http, calls } = client(() => new Response(null, { status: 204 }), { baseUrl: '' });
    expect(await http.json('/api/x', { query: { a: 1 } })).toBeUndefined();
    expect(calls[0]!.url).toBe('/api/x?a=1');
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init.headers).not.toHaveProperty('Authorization');
  });

  it('toQuery drops empty values and writes booleans as 1/0', () => {
    expect(toQuery({ a: 'x y', b: true, c: false, d: undefined, e: null, f: '', g: 0 })).toBe('?a=x+y&b=1&c=0&g=0');
    expect(toQuery({})).toBe('');
  });

  it('readNdjson yields each line, the last one without a newline too', async () => {
    const res = new Response('{"type":"a"}\n\n{"type":"b"}\n{"type":"c"}');
    const out: unknown[] = [];
    for await (const ev of readNdjson<{ type: string }>(res)) out.push(ev);
    expect(out).toEqual([{ type: 'a' }, { type: 'b' }, { type: 'c' }]);
  });
});
