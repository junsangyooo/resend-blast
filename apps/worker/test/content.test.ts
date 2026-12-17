import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Asset, Template, TemplateSummary } from '@email-blast/api';
import { patchSettings } from '../src/lib/settings';
import { addSenderDomain, call as callApp, fakeResend, resetBulk, setSending } from './sends-helpers';

const mocks = vi.hoisted(() => ({
  raiseAlert: vi.fn(async (..._args: unknown[]) => undefined),
  resolveAlert: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock('../src/services/alerts', () => ({ raiseAlert: mocks.raiseAlert, resolveAlert: mocks.resolveAlert }));

let app: typeof import('../src/app').app;
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
});

const call = (path: string, init: RequestInit & { json?: unknown } = {}) => callApp(app, path, init);
const post = (path: string, json: unknown) => call(path, { method: 'POST', json });
const save = async (json: unknown, id?: string) => {
  const res = id ? await call(`/api/templates/${id}`, { method: 'PUT', json }) : await post('/api/templates', json);
  expect(res.status, await res.clone().text()).toBe(id ? 200 : 201);
  return res.json<Template>();
};

beforeEach(async () => {
  await resetBulk();
  await addSenderDomain('resend');
  await setSending({ mode: 'resend' });
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe('templates', () => {
  it('stores HTML emails and derives the text part when none is given', async () => {
    const t = await save({ name: 'Launch', kind: 'html', subject: 'News\r\nfor {{name}}', html: '<h1>Hello {{name}}</h1><p><a href="https://example.com/go">Open</a></p>' });
    expect(t).toMatchObject({ name: 'Launch', kind: 'html', subject: 'News for {{name}}', text: 'Hello {{name}}\n\nOpen (https://example.com/go)', sendCount: 0 });
    const withText = await save({ text: 'Own text' }, t.id);
    expect(withText.text).toBe('Own text');
    // New HTML without text: the text follows the HTML again.
    expect((await save({ html: '<p>Changed</p>' }, t.id)).text).toBe('Changed');
    const list = await (await call('/api/templates')).json<TemplateSummary[]>();
    expect(list.map((x) => x.id)).toEqual([t.id]);
  });

  it('renders text emails with the chosen signature, the same way one-to-one mail does', async () => {
    await env.DB.prepare(
      "INSERT INTO signatures (id, name, text, logo_url, created_at, updated_at) VALUES ('sig1', 'Team', 'Example Team\nhttps://example.com', NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')",
    ).run();
    const t = await save({ name: 'Note', kind: 'text', subject: 'Hi', body: 'Hello {{name}},\nsee https://example.org <now>', signatureId: 'sig1' });
    expect(t.text).toBe('Hello {{name}},\nsee https://example.org <now>\n\n-- \nExample Team\nhttps://example.com');
    expect(t.html).toContain('Hello {{name}},<br>');
    expect(t.html).toContain('<a href="https://example.org">https://example.org</a> &lt;now&gt;');
    expect(t.html).toContain('data-eb="signature"');
    expect((await post('/api/templates', { name: 'Bad', kind: 'text', body: 'x', signatureId: 'nope' })).status).toBe(404);
  });

  it('renders studio emails from the block spec with the brand from settings', async () => {
    await patchSettings(env.DB, { brand: { companyName: 'Example Co', color: '#112233', contactEmail: 'help@example.com' } });
    const spec = {
      subject: 'ignored',
      showLogo: false,
      showFooter: true,
      blocks: [
        { id: 'b1', type: 'heading', text: 'Welcome {{name}}' },
        { id: 'b2', type: 'button', label: 'Open', url: 'https://example.com/start' },
      ],
    };
    const t = await save({ name: 'Studio', kind: 'studio', subject: 'Welcome', preheader: 'Short preview', spec });
    expect(t.spec).toEqual(spec);
    expect(t.html).toContain('Welcome {{name}}');
    expect(t.html).toContain('Short preview');
    // The button background is the brand color lightened for readable dark text.
    expect(t.html).toContain('background-color:#7c858f');
    expect(t.text).toContain('Open → (https://example.com/start)');
    expect(t.text).not.toContain('Short preview');
    expect((await post('/api/templates', { name: 'Bad', kind: 'studio', spec: { blocks: 'x' } })).status).toBe(400);
  });

  it('validates input, duplicates and deletes', async () => {
    expect((await post('/api/templates', { kind: 'html' })).status).toBe(400);
    expect((await post('/api/templates', { name: 'X', kind: 'mjml' })).status).toBe(400);
    expect((await post('/api/templates', { name: 'X', html: 'x'.repeat(500_001) })).status).toBe(400);
    const t = await save({ name: 'Base', html: '<p>Hi</p>' });
    const copy = await post(`/api/templates/${t.id}/duplicate`, {});
    expect(copy.status).toBe(201);
    expect(await copy.json<Template>()).toMatchObject({ name: 'Base (사본)', html: '<p>Hi</p>' });
    expect((await call(`/api/templates/${t.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/api/templates/${t.id}`)).status).toBe(404);
    expect((await call(`/api/templates/${t.id}`, { method: 'DELETE' })).status).toBe(404);
  });
});

describe('template test send', () => {
  it('sends one personalized copy with an inert unsubscribe link and counts it', async () => {
    const t = await save({ name: 'T', subject: 'Hi {{name}}', html: '<p>Hello {{email}}</p>' });
    const resend = fakeResend();
    const res = await post(`/api/templates/${t.id}/test`, { to: 'Me@Example.net', from: 'news@example.com', purpose: 'notice' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(resend.calls).toHaveLength(1);
    const body = resend.calls[0].body as { to: string[]; from: string; subject: string; html: string; text: string };
    expect(body).toMatchObject({ to: ['me@example.net'], from: '"Example News" <news@example.com>', subject: 'Hi' });
    expect(body.html).toContain('Hello me@example.net');
    expect(body.html).toContain('href="#"');
    const n = await env.DB.prepare("SELECT count FROM send_counts WHERE mode = 'resend'").first<{ count: number }>();
    expect(n?.count).toBe(1);
  });

  it('needs a purpose and sends what a bulk send of that purpose carries', async () => {
    const t = await save({ name: 'T', subject: 'Hi', html: '<p>Hello</p>' });
    expect((await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.com' })).status).toBe(400);
    const resend = fakeResend();
    expect((await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.com', purpose: 'ad' })).status).toBe(200);
    expect((await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.com', purpose: 'notice' })).status).toBe(200);
    const [ad, notice] = resend.calls.map((c) => c.body as { subject: string; html: string; text: string });
    expect(ad.subject).toBe('(광고) Hi');
    expect(ad.html).toContain('광고성 정보');
    expect(ad.text).toContain('광고성 정보');
    expect(notice.subject).toBe('Hi');
    expect(notice.html).toContain('data-eb-unsub-footer="notice"');
    expect(notice.html).not.toContain('광고');

    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none'").run();
    await setSending({ mode: 'cloudflare', cloudflareCap: 10 });
    const refused = await callApp(app, `/api/templates/${t.id}/test`, { method: 'POST', json: { to: 'me@example.net', from: 'news@example.com', purpose: 'ad' } }, {
      EMAIL: { send: vi.fn() } as unknown as SendEmail,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'not_configured', alert: 'ad_needs_resend' } });
  });

  it('a carrier with no answer in time: 504 send_unconfirmed, counted and audited as unconfirmed, the call aborted', async () => {
    const t = await save({ name: 'T', subject: 'Hi', html: '<p>Hi</p>' });
    const { PROVIDER_TIMING } = await import('../src/services/mailer');
    const before = PROVIDER_TIMING.timeoutMs;
    PROVIDER_TIMING.timeoutMs = 50;
    let aborted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn((_i: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => ((aborted = true), reject(init.signal!.reason))))),
    );
    try {
      const res = await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.com', purpose: 'notice' });
      expect(res.status).toBe(504);
      expect(await res.json()).toMatchObject({ error: { code: 'send_unconfirmed' } });
    } finally {
      PROVIDER_TIMING.timeoutMs = before;
    }
    expect(aborted).toBe(true);
    expect((await env.DB.prepare("SELECT count FROM send_counts WHERE mode = 'resend'").first<{ count: number }>())?.count).toBe(1);
    const audit = await env.DB.prepare("SELECT detail FROM audit_log WHERE action = 'template.test' AND target = ?").bind(t.id).first<{ detail: string }>();
    expect(JSON.parse(audit!.detail)).toMatchObject({ unconfirmed: true });
  });

  it('refuses suppressed addresses, a used-up day, and passes carrier refusals on with their alert', async () => {

    const t = await save({ name: 'T', subject: 'Hi', html: '<p>Hi</p>' });
    await env.DB.prepare("INSERT INTO suppressions (email, reason, created_at) VALUES ('gone@example.net', 'bounce', '2026-12-17T00:00:00.000Z')").run();
    expect((await post(`/api/templates/${t.id}/test`, { to: 'gone@example.net', from: 'news@example.com', purpose: 'notice' })).status).toBe(409);
    expect((await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.org', purpose: 'notice' })).status).toBe(400);
    // A domain set up for the other carrier cannot send this test (compose and bulk sends refuse it the same way).
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none'").run();
    const otherCarrier = await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.com', purpose: 'notice' });
    expect(otherCarrier.status).toBe(400);
    expect(await otherCarrier.json()).toMatchObject({ error: { code: 'invalid', alert: 'sender_unregistered' } });
    await env.DB.prepare("UPDATE domains SET cf_sending = 'none', resend_status = 'verified'").run();

    fakeResend(Response.json({ statusCode: 401, name: 'validation_error', message: 'API key is invalid' }, { status: 401 }));
    const refused = await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.com', purpose: 'notice' });
    expect(refused.status).toBe(502);
    expect(await refused.json()).toMatchObject({ error: { code: 'upstream', alert: 'resend_key_invalid' } });
    expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), 'resend_key_invalid', {});

    await setSending({ resendPlan: { daily: 1, monthly: 100 } });
    await env.DB.prepare("INSERT INTO send_counts (day, mode, count) VALUES (?, 'resend', 1)").bind(new Date().toISOString().slice(0, 10)).run();
    const used = await post(`/api/templates/${t.id}/test`, { to: 'me@example.net', from: 'news@example.com', purpose: 'notice' });
    expect(used.status).toBe(429);
    expect(await used.json()).toMatchObject({ error: { code: 'rate_limited', alert: 'resend_limit' } });
  });
});

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

describe('assets', () => {
  it('hosts a sniffed image at a public URL with long cache headers', async () => {
    const res = await post('/api/assets', { filename: 'logo.txt', contentType: 'text/html', content: b64(PNG) });
    expect(res.status, await res.clone().text()).toBe(201);
    const a = await res.json<Asset>();
    expect(a).toMatchObject({ contentType: 'image/png', size: PNG.length });
    expect(a.url).toBe(`http://localhost/a/${a.id}`);

    const img = await app.request(`/a/${a.id}`, {}, env);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(img.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(img.headers.get('x-content-type-options')).toBe('nosniff');
    expect(img.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(PNG);
    expect((await app.request('/a/..%2Fraw%2Fx', {}, env)).status).toBe(404);
    expect((await app.request('/a/0000000000missing', {}, env)).status).toBe(404);
  });

  it('accepts only PNG, JPEG, GIF and WebP up to 2 MB', async () => {
    expect((await post('/api/assets', { content: b64(new TextEncoder().encode('<svg onload=alert(1)>')) })).status).toBe(400);
    expect((await post('/api/assets', { content: '!!!' })).status).toBe(400);
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(PNG);
    let s = '';
    for (let i = 0; i < big.length; i += 0x8000) s += String.fromCharCode(...big.subarray(i, i + 0x8000));
    expect((await post('/api/assets', { content: btoa(s) })).status).toBe(400);
    const gif = new TextEncoder().encode('GIF89a\u0001\u0000');
    expect(await (await post('/api/assets', { content: b64(gif) })).json<Asset>()).toMatchObject({ contentType: 'image/gif' });
  });
});
