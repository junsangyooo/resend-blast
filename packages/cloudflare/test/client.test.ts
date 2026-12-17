import { describe, expect, it } from 'vitest';
import { CloudflareError, createCloudflare } from '../src/index.ts';
import { UA } from './fake-cloudflare.ts';

function stub(status: number, body: unknown, headers: Record<string, string> = {}) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  }) as unknown as typeof globalThis.fetch;
  return { seen, cf: createCloudflare({ token: 'cfut_secret', userAgent: UA, fetch }) };
}

const failing = (status: number, code: number, headers: Record<string, string> = {}) =>
  stub(status, { success: false, errors: [{ code, message: `code ${code}` }], messages: [], result: null }, headers).cf;

async function kindOf(p: Promise<unknown>) {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return (e as CloudflareError).kind;
  }
}

describe('client', () => {
  it('sends the bearer token, the User-Agent and JSON, and unwraps the envelope', async () => {
    const { seen, cf } = stub(200, { success: true, errors: [], messages: [], result: { ok: 1 } });
    expect(await cf.send('POST', '/x', { a: 1 })).toEqual({ ok: 1 });
    const h = new Headers(seen[0].init.headers);
    expect(seen[0].url).toBe('https://api.cloudflare.com/client/v4/x');
    expect(h.get('authorization')).toBe('Bearer cfut_secret');
    expect(h.get('user-agent')).toBe(UA);
    expect(h.get('content-type')).toBe('application/json');
    expect(seen[0].init.body).toBe('{"a":1}');
  });

  it('refuses to start without a User-Agent', () => {
    expect(() => createCloudflare({ token: 't', userAgent: '' })).toThrow(/userAgent/);
  });

  it('maps numeric codes to typed kinds before the HTTP status', async () => {
    expect(await kindOf(failing(403, 10042).get('/a'))).toBe('r2_not_entitled');
    expect(await kindOf(failing(404, 10007).get('/a'))).toBe('subdomain_missing');
    expect(await kindOf(failing(409, 10031).get('/a'))).toBe('subdomain_unavailable');
    expect(await kindOf(failing(400, 2008).get('/a'))).toBe('mx_conflict');
    expect(await kindOf(failing(429, 10004).get('/a'))).toBe('throttled');
    expect(await kindOf(failing(401, 1000).get('/a'))).toBe('wrong_token_type');
    expect(await kindOf(failing(409, 10073).get('/a'))).toBe('conflict');
    expect(await kindOf(failing(403, 10105).get('/a'))).toBe('not_entitled');
    expect(await kindOf(failing(403, 10000).get('/a'))).toBe('forbidden');
    expect(await kindOf(failing(401, 10001).get('/a'))).toBe('unauthorized');
    expect(await kindOf(failing(503, 1).get('/a'))).toBe('server');
  });

  it('keeps retry-after and a diagnostic without the token', async () => {
    try {
      await failing(429, 971, { 'retry-after': '300' }).get('/a');
      expect.unreachable();
    } catch (e) {
      const err = e as CloudflareError;
      expect(err.kind).toBe('throttled');
      expect(err.retryAfter).toBe(300);
      expect(err.codes).toEqual([971]);
      expect(err.diagnostic).toBe('429: 971 code 971');
      expect(err.diagnostic).not.toContain('cfut_secret');
    }
  });

  it('treats success:false on 200 and non-JSON bodies as errors, and a thrown fetch as network', async () => {
    expect(await kindOf(stub(200, { success: false, errors: [{ code: 2008, message: 'mx' }] }).cf.get('/a'))).toBe('mx_conflict');
    expect(await kindOf(stub(502, '<html>bad gateway</html>').cf.get('/a'))).toBe('server');
    const cf = createCloudflare({ token: 't', userAgent: UA, fetch: (async () => { throw new TypeError('getaddrinfo ENOTFOUND'); }) as unknown as typeof fetch });
    expect(await kindOf(cf.get('/a'))).toBe('network');
  });

  it('walks page/per_page lists until the last page', async () => {
    const calls: string[] = [];
    const fetch = (async (url: string) => {
      calls.push(url);
      const page = Number(new URL(url).searchParams.get('page'));
      return Response.json({ success: true, errors: [], result: page === 1 ? [1, 2] : [3], result_info: { page, per_page: 2, total_pages: 2 } });
    }) as unknown as typeof globalThis.fetch;
    const cf = createCloudflare({ token: 't', userAgent: UA, fetch });
    expect(await cf.pages('/zones', { 'account.id': 'a1', per_page: 2 })).toEqual([1, 2, 3]);
    expect(calls.map((u) => new URL(u).search)).toEqual(['?per_page=2&account.id=a1&page=1', '?per_page=2&account.id=a1&page=2']);
  });
});
