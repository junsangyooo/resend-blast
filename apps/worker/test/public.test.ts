import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeUnsubToken } from '@email-blast/core/unsubscribe';
import { app } from '../src/app';
import { patchSettings } from '../src/lib/settings';
import { maskEmail } from '../src/routes/public';
import { resetBulk, testEnv, UNSUB_SECRET } from './sends-helpers';

const page = (path: string, init: RequestInit = {}, extra: Partial<Env> = {}) => app.request(path, init, testEnv(extra));
const oneClick = (path: string) =>
  page(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
const reason = (email: string) => env.DB.prepare('SELECT reason, source FROM suppressions WHERE email = ?').bind(email).first<{ reason: string; source: string }>();

beforeEach(async () => {
  await resetBulk();
  await patchSettings(env.DB, { brand: { companyName: 'Example Co', contactEmail: 'help@example.com' } });
});

describe('/u/:token', () => {
  it('shows a confirm page without scripts, with the address masked and a strict CSP', async () => {
    const res = await page(`/u/${await makeUnsubToken('kim@example.net', 's1', UNSUB_SECRET)}`, { headers: { 'Accept-Language': 'en-US,en;q=0.9' } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Example Co');
    expect(html).toContain('ki***@example.net');
    expect(html).not.toContain('kim@example.net');
    expect(html).toContain('<form method="post"><button type="submit">Unsubscribe</button></form>');
    expect(html).not.toMatch(/<script/i);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(/^default-src 'none'; style-src 'nonce-[A-Za-z0-9_-]+'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/);
    expect(html).toContain(`<style nonce="${csp.match(/nonce-([^']+)/)![1]}">`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    // GET alone changes nothing (link scanners open links).
    expect(await reason('kim@example.net')).toBeNull();
  });

  it('unsubscribes on the one-click POST and offers a resubscribe link', async () => {
    const res = await oneClick(`/u/${await makeUnsubToken('Kim@Example.net', 's1', UNSUB_SECRET)}`);
    expect(res.status).toBe(200);
    expect(await reason('kim@example.net')).toEqual({ reason: 'unsubscribe', source: 'send:s1' });
    const html = await res.text();
    expect(html).toContain('수신거부 완료');
    const link = html.match(/href="http:\/\/localhost(\/u\/[^"]+)"/)![1];
    const audit = await env.DB.prepare("SELECT actor, target FROM audit_log WHERE action = 'suppression.unsubscribe'").first();
    expect(audit).toEqual({ actor: 'public:unsubscribe', target: 'kim@example.net' });

    // The resubscribe link confirms first, then lifts the unsubscribe.
    expect(await (await page(link)).text()).toContain('<button type="submit">다시 받기</button>');
    const back = await page(link, { method: 'POST' });
    expect(await back.text()).toContain('수신 재개 완료');
    expect(await reason('kim@example.net')).toBeNull();
  });

  it('does not let the person lift a bounce or complaint, and keeps the more severe reason', async () => {
    await env.DB.prepare("INSERT INTO suppressions (email, reason, source, created_at) VALUES ('kim@example.net', 'complaint', 'resend:x', '2026-12-17T00:00:00.000Z')").run();
    await oneClick(`/u/${await makeUnsubToken('kim@example.net', 's1', UNSUB_SECRET)}`);
    expect((await reason('kim@example.net'))?.reason).toBe('complaint');
    const res = await page(`/u/${await makeUnsubToken('kim@example.net', 's1', UNSUB_SECRET, 'resub')}`, { method: 'POST' });
    const html = await res.text();
    expect(html).toContain('수신 재개 불가');
    expect(html).toContain('help@example.com');
    expect((await reason('kim@example.net'))?.reason).toBe('complaint');
  });

  it('rejects tampered, foreign and malformed tokens without acting', async () => {
    const token = await makeUnsubToken('kim@example.net', 's1', UNSUB_SECRET);
    const [body, sig] = token.split('.');
    const forged = `${btoa(JSON.stringify({ e: 'lee@example.net', s: 's1', p: 'unsub', t: 0 })).replace(/=+$/, '')}.${sig}`;
    for (const bad of [forged, `${body}.${sig.slice(1)}A`, await makeUnsubToken('kim@example.net', 's1', 'another-secret'), 'garbage']) {
      const res = await oneClick(`/u/${bad}`);
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('잘못된 링크');
    }
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM suppressions').first()).toEqual({ n: 0 });
  });

  it('acts on the token purpose only: an unsubscribe link never resubscribes', async () => {
    await env.DB.prepare("INSERT INTO suppressions (email, reason, created_at) VALUES ('kim@example.net', 'unsubscribe', '2026-12-17T00:00:00.000Z')").run();
    await oneClick(`/u/${await makeUnsubToken('kim@example.net', 's1', UNSUB_SECRET, 'unsub')}`);
    expect((await reason('kim@example.net'))?.reason).toBe('unsubscribe');
  });

  it('answers 503 when the signing secret is not configured', async () => {
    const res = await page(`/u/${await makeUnsubToken('kim@example.net', 's1', UNSUB_SECRET)}`, {}, { UNSUBSCRIBE_SECRET: undefined });
    expect(res.status).toBe(503);
  });
});

describe('maskEmail', () => {
  it('keeps at most two leading characters of the local part', () => {
    expect(maskEmail('kim@example.net')).toBe('ki***@example.net');
    expect(maskEmail('ab@example.net')).toBe('a***@example.net');
    expect(maskEmail('a@example.net')).toBe('a***@example.net');
    expect(maskEmail('broken')).toBe('***');
  });
});
