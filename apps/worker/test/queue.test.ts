import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendSummary } from '@email-blast/api';
import { verifyUnsubToken } from '@email-blast/core/unsubscribe';
import { storeIncoming } from '../src/mail/receive';
import { getSettings } from '../src/lib/settings';
import { trackReply } from '../src/services/sends/track';
import { incoming } from './helpers';
import { addSenderDomain, bindingError, call, cfLimit, fakeBinding, fakeResend, insertList, insertTemplate, members, resetBulk, setSending, testEnv, UNSUB_SECRET } from './sends-helpers';

const mocks = vi.hoisted(() => ({
  raiseAlert: vi.fn(async (..._args: unknown[]) => undefined),
  resolveAlert: vi.fn(async (..._args: unknown[]) => undefined),
  notify: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock('../src/services/alerts', () => ({ raiseAlert: mocks.raiseAlert, resolveAlert: mocks.resolveAlert }));
vi.mock('../src/services/notify', () => ({ notify: mocks.notify }));

// The Worker entry already loaded the real services: load the app graph again after the mocks.
let app: typeof import('../src/app').app;
let runSendQueues: typeof import('../src/services/sends/queue').runSendQueues;
let QUEUE_TIMING: typeof import('../src/services/sends/queue').QUEUE_TIMING;
let timingDefaults: typeof QUEUE_TIMING;
beforeAll(async () => {
  vi.resetModules();
  ({ app } = await import('../src/app'));
  ({ runSendQueues, QUEUE_TIMING } = await import('../src/services/sends/queue'));
  timingDefaults = { ...QUEUE_TIMING };
});

beforeEach(async () => {
  await resetBulk();
  await addSenderDomain('resend');
  await setSending({ mode: 'resend', resendPlan: { daily: 100, monthly: 3000 } });
  await insertTemplate();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(QUEUE_TIMING, timingDefaults);
});

/** A Resend fetch that never answers on its own: settles only when its signal aborts (records whether it did). */
function hangingResend() {
  const calls: { headers: Headers; body: unknown; aborted: boolean }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const call = { headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : null, aborted: false };
          calls.push(call);
          init?.signal?.addEventListener('abort', () => ((call.aborted = true), reject(init.signal!.reason)));
        }),
    ),
  );
  return calls;
}

async function start(body: Record<string, unknown> = {}, extra: Partial<Env> = {}): Promise<SendSummary> {
  const res = await call(app, '/api/sends', { method: 'POST', json: { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com', ...body } }, extra);
  expect(res.status, await res.clone().text()).toBe(201);
  return res.json();
}

const recipients = (sendId: string) =>
  env.DB.prepare('SELECT email, status, skip_reason, provider_id, message_id, attempts, attempt_at, error FROM send_recipients WHERE send_id = ? ORDER BY rowid')
    .bind(sendId)
    .all<{ email: string; status: string; skip_reason: string | null; provider_id: string | null; message_id: string | null; attempts: number; attempt_at: string | null; error: string | null }>()
    .then((r) => r.results);
const sendRow = (id: string) => env.DB.prepare('SELECT status, alert, lease_until FROM sends WHERE id = ?').bind(id).first<{ status: string; alert: string | null; lease_until: string | null }>();
const counted = () => env.DB.prepare('SELECT COALESCE(SUM(count), 0) AS n FROM send_counts').first<{ n: number }>().then((r) => r?.n ?? 0);
const later = (ms: number) => new Date(Date.now() + ms);

describe('runSendQueues — Resend', () => {
  it('sends one personalized batch with unsubscribe headers and an idempotency key, then marks the send done', async () => {
    await insertList('l1', [
      { email: 'kim@example.net', name: 'Kim', fields: { company: 'Example Co' } },
      { email: 'lee@example.net', name: null },
      { email: 'park@example.org', name: 'Park' },
    ]);
    await env.DB.prepare("UPDATE templates SET html = '<p>Hello {{name}} at {{company}}</p>'").run();
    const resend = fakeResend();
    const s = await start();
    expect(s.status).toBe('sending');

    await runSendQueues(testEnv(), new Date());

    expect(resend.calls).toHaveLength(1);
    const [batch] = resend.calls;
    expect(batch.url).toBe('https://api.resend.com/emails/batch');
    expect(batch.headers.get('idempotency-key')).toMatch(/^batch-[0-9a-f]{64}$/);
    const mails = batch.body as { to: string[]; subject: string; html: string; text: string; headers: Record<string, string>; tags: { name: string; value: string }[] }[];
    expect(mails.map((m) => m.to[0])).toEqual(['kim@example.net', 'lee@example.net', 'park@example.org']);
    expect(mails[0].subject).toBe('Hi Kim');
    expect(mails[0].html).toContain('Hello Kim at Example Co');
    // The fixed unsubscribe line was added to both parts, with this recipient's own signed link.
    const link = mails[0].headers['List-Unsubscribe'].match(/^<(https?:\/\/[^>]+\/u\/([^>]+))>$/);
    expect(link).not.toBeNull();
    expect(mails[0].html).toContain(link![1]);
    expect(mails[0].text).toContain(link![1]);
    expect(await verifyUnsubToken(link![2], UNSUB_SECRET, 'unsub')).toEqual({ email: 'kim@example.net', sendId: s.id, purpose: 'unsub' });
    expect(mails[0].headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mails[0].tags).toEqual([{ name: 'send', value: s.id }]);

    const rows = await recipients(s.id);
    expect(rows.map((r) => [r.status, r.provider_id])).toEqual([
      ['sent', 're-1'],
      ['sent', 're-2'],
      ['sent', 're-3'],
    ]);
    expect(await sendRow(s.id)).toMatchObject({ status: 'done', lease_until: null });
    expect(await counted()).toBe(3);
    expect(mocks.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'send', ref: { type: 'send', id: s.id }, params: { sent: 3, failed: 0, skipped: 0 } }));
    expect(mocks.resolveAlert).toHaveBeenCalledWith(expect.anything(), 'resend_limit');
  });

  it('never sends to an address suppressed after the send was made', async () => {
    await insertList('l1', members(3));
    const resend = fakeResend();
    const s = await start();
    await env.DB.prepare("INSERT INTO suppressions (email, reason, created_at) VALUES ('p2@example.net', 'unsubscribe', '2026-12-17T00:00:00.000Z')").run();

    await runSendQueues(testEnv(), new Date());

    expect((resend.calls[0].body as { to: string[] }[]).map((m) => m.to[0])).toEqual(['p1@example.net', 'p3@example.net']);
    expect((await recipients(s.id)).map((r) => [r.email, r.status, r.skip_reason])).toEqual([
      ['p1@example.net', 'sent', null],
      ['p2@example.net', 'skipped', 'suppressed'],
      ['p3@example.net', 'sent', null],
    ]);
    expect((await sendRow(s.id))?.status).toBe('done');
  });

  it('pauses when the day allowance runs out and pins the limit alert; resume waits for the allowance', async () => {
    await setSending({ resendPlan: { daily: 5, monthly: 3000 } });
    await insertList('l1', members(3));
    const resend = fakeResend();
    const s = await start();
    // Other mail used the rest of today's plan meanwhile.
    await env.DB.prepare("INSERT INTO send_counts (day, mode, count) VALUES (?, 'resend', 4)").bind(new Date().toISOString().slice(0, 10)).run();

    await runSendQueues(testEnv(), new Date());

    expect((resend.calls[0].body as unknown[]).length).toBe(1);
    expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: 'resend_limit' });
    expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), 'resend_limit', expect.objectContaining({ period: 'day', limit: 5 }));
    expect((await recipients(s.id)).map((r) => r.status)).toEqual(['sent', 'queued', 'queued']);

    const resumed = await call(app, `/api/sends/${s.id}/resume`, { method: 'POST', json: {} });
    expect((await resumed.json<SendSummary>()).status).toBe('sending');
    await runSendQueues(testEnv(), new Date());
    expect(resend.calls).toHaveLength(1);
    expect((await sendRow(s.id))?.status).toBe('paused');
  });

  it("pauses on the carrier's own quota answer and keeps the recipients queued", async () => {
    await insertList('l1', members(2));
    fakeResend(Response.json({ statusCode: 429, name: 'daily_quota_exceeded', message: 'quota' }, { status: 429 }));
    const s = await start();
    await runSendQueues(testEnv(), new Date());
    expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: 'resend_limit' });
    expect((await recipients(s.id)).map((r) => [r.status, r.attempt_at])).toEqual([
      ['queued', null],
      ['queued', null],
    ]);
    expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), 'resend_limit', expect.objectContaining({ period: 'day' }));
    expect(await counted()).toBe(0);
  });

  it('fails the send with an alert when Resend refuses the key', async () => {
    await insertList('l1', members(2));
    fakeResend(Response.json({ statusCode: 401, name: 'validation_error', message: 'API key is invalid' }, { status: 401 }));
    const s = await start();
    await runSendQueues(testEnv(), new Date());
    expect(await sendRow(s.id)).toMatchObject({ status: 'failed', alert: 'resend_key_invalid' });
    expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), 'resend_key_invalid', {});
    expect((await recipients(s.id)).every((r) => r.status === 'queued' && r.attempt_at === null)).toBe(true);
  });

  it('re-sends a batch Resend did not answer with the same idempotency key and body', async () => {
    await insertList('l1', members(2));
    const resend = fakeResend(new Error('connection reset'));
    const s = await start();
    await runSendQueues(testEnv(), new Date());
    const rows = await recipients(s.id);
    expect(rows.every((r) => r.status === 'queued' && r.attempt_at !== null)).toBe(true);
    expect((await sendRow(s.id))?.status).toBe('sending');

    await runSendQueues(testEnv(), new Date());
    expect(resend.calls).toHaveLength(2);
    expect(resend.calls[1].headers.get('idempotency-key')).toBe(resend.calls[0].headers.get('idempotency-key'));
    expect(resend.calls[1].body).toEqual(resend.calls[0].body);
    expect((await recipients(s.id)).map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  it('a batch call Resend does not answer in time is aborted and kept claimed, then sent again identically', async () => {
    await insertList('l1', members(2));
    QUEUE_TIMING.providerTimeoutMs = 50;
    const hung = hangingResend();
    const s = await start();
    const t0 = Date.now();
    await runSendQueues(testEnv(), new Date());
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(hung).toHaveLength(1);
    expect(hung[0].aborted).toBe(true);
    // Possibly sent: still claimed, never back in the queue as unsent.
    expect((await recipients(s.id)).map((r) => [r.status, r.attempt_at !== null, r.error])).toEqual([['queued', true, null], ['queued', true, null]]);

    const resend = fakeResend();
    await runSendQueues(testEnv(), new Date());
    expect(resend.calls[0].headers.get('idempotency-key')).toBe(hung[0].headers.get('idempotency-key'));
    expect(resend.calls[0].body).toEqual(hung[0].body);
    expect((await recipients(s.id)).map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  it('a leftover claim is sent again in its first order, and stays claimed while Resend still works on the first try', async () => {
    await insertList('l1', members(2));
    const s = await start();
    // The first try sent p2 (fewer attempts) before p1 and got no answer.
    const claimedAt = '2026-12-17T00:00:00.000Z';
    await env.DB.batch([
      env.DB.prepare("UPDATE send_recipients SET attempt_at = ?, attempts = CASE WHEN email = 'p1@example.net' THEN 2 ELSE 1 END WHERE send_id = ?").bind(claimedAt, s.id),
    ]);
    const busy = fakeResend(Response.json({ name: 'concurrent_idempotent_requests', message: 'Same key in progress' }, { status: 409 }));
    await runSendQueues(testEnv(), new Date());
    expect((busy.calls[0].body as { to: string[] }[]).map((m) => m.to[0])).toEqual(['p2@example.net', 'p1@example.net']);
    // Not queued again with a new key: still the same claim.
    expect((await recipients(s.id)).map((r) => [r.status, r.attempt_at])).toEqual([['queued', claimedAt], ['queued', claimedAt]]);

    const resend = fakeResend();
    await runSendQueues(testEnv(), new Date());
    expect(resend.calls[0].headers.get('idempotency-key')).toBe(busy.calls[0].headers.get('idempotency-key'));
    expect((await recipients(s.id)).map((r) => r.status)).toEqual(['sent', 'sent']);
  });

  describe('a batch that may have gone out is only ever sent again whole, under its first key', () => {
    const toList = (body: unknown) => (body as { to: string[] }[]).map((m) => m.to[0]);

    it('timeouts on a batch with mixed attempts: the same key every time, then failed whole, never part of it', async () => {
      await insertList('l1', members(2));
      QUEUE_TIMING.providerTimeoutMs = 50;
      const s = await start();
      // p1 was put back once before (a rate limit), so the batch mixes attempts.
      await env.DB.prepare("UPDATE send_recipients SET attempts = 1 WHERE send_id = ? AND email = 'p1@example.net'").bind(s.id).run();
      const hung = hangingResend();
      for (let i = 0; i < 4; i++) await runSendQueues(testEnv(), new Date());
      expect(hung).toHaveLength(4);
      expect(new Set(hung.map((c) => c.headers.get('idempotency-key'))).size).toBe(1);
      expect(hung.every((c) => JSON.stringify(c.body) === JSON.stringify(hung[0].body))).toBe(true);
      // The 4th try left p1 without attempts: the batch cannot go again as it was, so all of it fails as timeout.
      expect((await recipients(s.id)).map((r) => [r.email, r.status, r.error])).toEqual([
        ['p1@example.net', 'failed', 'timeout'],
        ['p2@example.net', 'failed', 'timeout'],
      ]);
      vi.unstubAllGlobals();
      const resend = fakeResend();
      await runSendQueues(testEnv(), new Date());
      expect(resend.calls).toHaveLength(0);
      expect((await sendRow(s.id))?.status).toBe('done');
    });

    it('a 5xx on a batch where one member is out of attempts: the whole batch fails, the rest is not sent alone', async () => {
      await insertList('l1', members(2));
      const s = await start();
      await env.DB.prepare("UPDATE send_recipients SET attempts = CASE WHEN email = 'p1@example.net' THEN 4 ELSE 0 END WHERE send_id = ?").bind(s.id).run();
      const first = fakeResend(Response.json({ name: 'internal_server_error', message: 'boom' }, { status: 500 }));
      await runSendQueues(testEnv(), new Date());
      expect(toList(first.calls[0].body)).toEqual(['p2@example.net', 'p1@example.net']);
      expect((await recipients(s.id)).map((r) => [r.email, r.status, r.attempt_at, r.error])).toEqual([
        ['p1@example.net', 'failed', null, 'timeout'],
        ['p2@example.net', 'failed', null, 'timeout'],
      ]);
      vi.unstubAllGlobals();
      const next = fakeResend();
      await runSendQueues(testEnv(), new Date());
      expect(next.calls).toHaveLength(0);
      // The send screen counts them apart for the retry confirm.
      const detail = await (await call(app, `/api/sends/${s.id}`)).json<SendSummary>();
      expect(detail.counts).toMatchObject({ failed: 2, timedOut: 2 });
    });

    it('a claim left by a run that died, with a member out of attempts: failed whole, no call', async () => {
      await insertList('l1', members(2));
      const s = await start();
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE send_recipients SET attempt_at = '2026-12-17T00:00:00.000Z', attempts = CASE WHEN email = 'p1@example.net' THEN 5 ELSE 2 END WHERE send_id = ?",
        ).bind(s.id),
        env.DB.prepare("UPDATE sends SET lease_until = '2000-01-01T00:00:00.000Z' WHERE id = ?").bind(s.id),
      ]);
      const resend = fakeResend();
      await runSendQueues(testEnv(), new Date());
      expect(resend.calls).toHaveLength(0);
      expect((await recipients(s.id)).map((r) => [r.status, r.error])).toEqual([['failed', 'timeout'], ['failed', 'timeout']]);
    });

    it('stopped and resumed after a timeout: the next run sends the same batch under the same key', async () => {
      await insertList('l1', members(2));
      QUEUE_TIMING.providerTimeoutMs = 50;
      const s = await start();
      const hung = hangingResend();
      await runSendQueues(testEnv(), new Date());
      vi.unstubAllGlobals();
      expect((await call(app, `/api/sends/${s.id}/stop`, { method: 'POST' })).status).toBe(200);
      expect((await call(app, `/api/sends/${s.id}/resume`, { method: 'POST' })).status).toBe(200);
      const resend = fakeResend();
      await runSendQueues(testEnv(), new Date());
      expect(resend.calls).toHaveLength(1);
      expect(resend.calls[0].headers.get('idempotency-key')).toBe(hung[0].headers.get('idempotency-key'));
      expect((await recipients(s.id)).map((r) => r.status)).toEqual(['sent', 'sent']);
    });
  });

  it('splits a batch refused for one address until that one is alone; retry failed queues it again', async () => {
    await insertList('l1', members(4));
    const bodies: string[][] = [];
    let refuse = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const mails = JSON.parse(String(init?.body)) as { to: string[] }[];
        bodies.push(mails.map((m) => m.to[0]));
        if (refuse && mails.some((m) => m.to[0] === 'p3@example.net')) {
          return Response.json({ statusCode: 422, name: 'validation_error', message: 'Invalid `to` field. The email address needs to follow the `email@example.com` format.' }, { status: 422 });
        }
        return Response.json({ data: mails.map((_, i) => ({ id: `re-${bodies.length}-${i}` })) });
      }),
    );
    const s = await start();
    await runSendQueues(testEnv(), new Date());
    expect(bodies).toEqual([
      ['p1@example.net', 'p2@example.net', 'p3@example.net', 'p4@example.net'],
      ['p1@example.net', 'p2@example.net'],
      ['p3@example.net', 'p4@example.net'],
      ['p3@example.net'],
      ['p4@example.net'],
    ]);
    expect((await recipients(s.id)).map((r) => [r.email, r.status, r.error])).toEqual([
      ['p1@example.net', 'sent', null],
      ['p2@example.net', 'sent', null],
      ['p3@example.net', 'failed', 'validation_error'],
      ['p4@example.net', 'sent', null],
    ]);
    expect((await sendRow(s.id))?.status).toBe('done');

    refuse = false;
    const retried = await call(app, `/api/sends/${s.id}/retry-failed`, { method: 'POST', json: {} });
    expect(retried.status, await retried.clone().text()).toBe(200);
    expect(await retried.json<SendSummary>()).toMatchObject({ status: 'sending', counts: { queued: 1, failed: 0 } });
    await runSendQueues(testEnv(), new Date());
    expect((await recipients(s.id)).every((r) => r.status === 'sent')).toBe(true);
    expect((await call(app, `/api/sends/${s.id}/retry-failed`, { method: 'POST', json: {} })).status).toBe(409);
  });

  it('stops a send whose sender or content the carrier refuses, instead of failing every recipient', async () => {
    await insertList('l1', members(3));
    fakeResend(Response.json({ statusCode: 422, name: 'validation_error', message: 'Invalid `from` field. The email address needs to follow the `email@example.com` format.' }, { status: 422 }));
    const s = await start();
    await runSendQueues(testEnv(), new Date());
    expect(await sendRow(s.id)).toMatchObject({ status: 'failed', alert: 'send_failed' });
    expect((await recipients(s.id)).every((r) => r.status === 'queued' && r.attempt_at === null)).toBe(true);
    expect(mocks.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ alert: 'send_failed', params: { reason: 'rejected', error: 'validation_error' } }));
  });

  it('skips on resume the people another send reached meanwhile with the same template', async () => {
    await insertList('l1', members(3));
    const resend = fakeResend();
    const a = await start();
    await call(app, `/api/sends/${a.id}/stop`, { method: 'POST', json: {} });
    const b = await start();
    await runSendQueues(testEnv(), new Date());
    expect((await recipients(b.id)).map((r) => r.status)).toEqual(['sent', 'sent', 'sent']);

    const resumed = await call(app, `/api/sends/${a.id}/resume`, { method: 'POST', json: {} });
    expect(await resumed.json<SendSummary>()).toMatchObject({ status: 'sending', counts: { queued: 0, skipped: 3 } });
    expect((await recipients(a.id)).map((r) => r.skip_reason)).toEqual(['prior', 'prior', 'prior']);
    await runSendQueues(testEnv(), new Date());
    expect(resend.calls).toHaveLength(1);
    expect((await sendRow(a.id))?.status).toBe('done');
  });

  it('runs one queue at a time: a live lock holds a second run back, a stale one is taken over', async () => {
    await insertList('l1', members(1));
    const resend = fakeResend();
    const s = await start();
    await env.DB.prepare("INSERT INTO job_locks (name, until) VALUES ('send_queue', ?)").bind(later(60_000).toISOString()).run();
    await runSendQueues(testEnv(), new Date());
    expect(resend.calls).toHaveLength(0);
    await env.DB.prepare("UPDATE job_locks SET until = '2000-01-01T00:00:00.000Z'").run();
    await runSendQueues(testEnv(), new Date());
    expect(resend.calls).toHaveLength(1);
    expect((await sendRow(s.id))?.status).toBe('done');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM job_locks').first()).toEqual({ n: 0 });
  });

  it('fails a send whose carrier is no longer configured', async () => {
    await insertList('l1', members(1));
    fakeResend();
    const s = await start();
    await setSending({ mode: 'cloudflare' });
    await runSendQueues(testEnv(), new Date());
    expect(await sendRow(s.id)).toMatchObject({ status: 'failed', alert: 'sending_not_configured' });
  });
});

describe('runSendQueues — schedules', () => {
  it('starts a due schedule, re-checking suppressions and the allowance at run time', async () => {
    await setSending({ resendPlan: { daily: 2, monthly: 3000 } });
    await insertList('l1', members(4));
    const resend = fakeResend();
    const s = await start({ at: later(5 * 60_000).toISOString() });
    expect(s.status).toBe('scheduled');
    expect((await recipients(s.id)).every((r) => r.status === 'queued')).toBe(true);
    await env.DB.prepare("INSERT INTO suppressions (email, reason, created_at) VALUES ('p1@example.net', 'bounce', '2026-12-17T00:00:00.000Z')").run();

    await runSendQueues(testEnv(), new Date());
    expect(resend.calls).toHaveLength(0);
    expect((await sendRow(s.id))?.status).toBe('scheduled');

    await runSendQueues(testEnv(), later(6 * 60_000));
    expect((resend.calls[0].body as { to: string[] }[]).map((m) => m.to[0])).toEqual(['p2@example.net', 'p3@example.net']);
    expect((await recipients(s.id)).map((r) => [r.status, r.skip_reason])).toEqual([
      ['skipped', 'suppressed'],
      ['sent', null],
      ['sent', null],
      ['skipped', 'over_cap'],
    ]);
    expect((await sendRow(s.id))?.status).toBe('done');
  });

  it('marks a schedule found over an hour late as missed instead of sending it', async () => {
    await insertList('l1', members(2));
    const resend = fakeResend();
    const s = await start({ at: later(5 * 60_000).toISOString() });
    await runSendQueues(testEnv(), later(3 * 3_600_000));
    expect(resend.calls).toHaveLength(0);
    expect(await sendRow(s.id)).toMatchObject({ status: 'failed', alert: 'send_failed' });
    expect((await recipients(s.id)).map((r) => r.skip_reason)).toEqual(['missed', 'missed']);
    expect(mocks.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ alert: 'send_failed', params: { reason: 'missed' } }));
  });

  it('pauses a due schedule when nothing is left of the allowance', async () => {
    await setSending({ resendPlan: { daily: 1, monthly: 3000 } });
    await insertList('l1', members(1));
    fakeResend();
    const s = await start({ at: later(5 * 60_000).toISOString() });
    await env.DB.prepare("INSERT INTO send_counts (day, mode, count) VALUES (?, 'resend', 1)").bind(later(6 * 60_000).toISOString().slice(0, 10)).run();
    await runSendQueues(testEnv(), later(6 * 60_000));
    expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: 'resend_limit' });
  });

  it('resuming a schedule paused at its start applies the split its start would have made', async () => {
    await setSending({ resendPlan: { daily: 1, monthly: 3000 } });
    await insertList('l1', members(3));
    fakeResend();
    const s = await start({ at: later(5 * 60_000).toISOString() });
    const today = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("INSERT INTO send_counts (day, mode, count) VALUES (?, 'resend', 1)").bind(today).run();
    await runSendQueues(testEnv(), later(6 * 60_000));
    expect((await sendRow(s.id))?.status).toBe('paused');
    // Nothing left today: resume is refused like a new send.
    const refused = await call(app, `/api/sends/${s.id}/resume`, { method: 'POST', json: {} });
    expect(refused.status).toBe(429);
    await setSending({ resendPlan: { daily: 2, monthly: 3000 } });
    const resumed = await call(app, `/api/sends/${s.id}/resume`, { method: 'POST', json: {} });
    expect(await resumed.json<SendSummary>()).toMatchObject({ status: 'sending', counts: { queued: 1, skipped: 2 } });
    expect((await recipients(s.id)).map((r) => r.skip_reason)).toEqual([null, 'over_cap', 'over_cap']);
  });
});

describe('runSendQueues — Cloudflare', () => {
  beforeEach(async () => {
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none'").run();
    await setSending({
      mode: 'cloudflare',
      cloudflareCap: 2,
      cloudflareLimit: { daily: 100, quota: { unit: 'day', value: 100 }, sent: 0, resetsAt: later(3_600_000).toISOString(), recipientMode: 'arbitrary', fetchedAt: new Date().toISOString() },
    });
  });

  it('sends one mail per call within the cap and stores the Message-ID for reply tracking', async () => {
    await insertList('l1', members(3));
    const cf = fakeBinding({ messageId: 'abc@cf.example.com' }, { messageId: '<def@cf.example.com>' });
    const s = await start({ transactionalConfirmed: true }, { EMAIL: cf.binding });
    expect((await recipients(s.id)).map((r) => r.skip_reason)).toEqual([null, null, 'over_cap']);

    await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
    expect(cf.sent).toHaveLength(2);
    expect(cf.sent[0]).toMatchObject({ to: ['p1@example.net'], headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
    expect((await recipients(s.id)).map((r) => [r.status, r.message_id])).toEqual([
      ['sent', '<abc@cf.example.com>'],
      ['sent', '<def@cf.example.com>'],
      ['skipped', null],
    ]);
    expect((await sendRow(s.id))?.status).toBe('done');
  });

  it("pauses on Cloudflare's daily limit and fails on a plan refusal", async () => {
    await insertList('l1', members(2));
    const daily = fakeBinding(bindingError('E_DAILY_LIMIT_EXCEEDED'));
    const s = await start({ transactionalConfirmed: true }, { EMAIL: daily.binding });
    await runSendQueues(testEnv({ EMAIL: daily.binding }), new Date());
    expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: 'cf_daily_limit' });
    // The resume time read from the account (setSending above) goes on the alert.
    const resetAt = (await getSettings(env.DB)).sending.cloudflareLimit!.resetsAt;
    expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), 'cf_daily_limit', { resetAt });

    await call(app, `/api/sends/${s.id}/resume`, { method: 'POST', json: {} });
    const paid = fakeBinding(bindingError('E_RECIPIENT_PLAN_RESTRICTED'));
    await runSendQueues(testEnv({ EMAIL: paid.binding }), new Date());
    expect(await sendRow(s.id)).toMatchObject({ status: 'failed', alert: 'cf_paid_required' });
  });

  it('waits for a cap when neither the cap nor Cloudflare\'s limit is known; a known limit is enough', async () => {
    await insertList('l1', members(2));
    const cf = fakeBinding();
    // The plan is known (a bulk send may start), but Cloudflare has not resolved the daily quota.
    await setSending({ cloudflareCap: null, cloudflareLimit: cfLimit('arbitrary', null) });
    const refused = await call(app, '/api/sends', { method: 'POST', json: { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com', transactionalConfirmed: true } }, { EMAIL: cf.binding });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'not_configured', alert: 'cap_unset' } });

    await setSending({ cloudflareLimit: { daily: 100, quota: { unit: 'day', value: 100 }, sent: 0, resetsAt: later(3_600_000).toISOString(), recipientMode: 'arbitrary', fetchedAt: new Date().toISOString() } });
    const s = await start({ transactionalConfirmed: true }, { EMAIL: cf.binding });
    // The daily limit becomes unknown again before the run (the plan still read as paid): the send waits instead of running unbounded.
    await setSending({ cloudflareLimit: cfLimit('arbitrary', null) });
    await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
    expect(cf.sent).toHaveLength(0);
    expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: 'cap_unset' });
    expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), 'cap_unset', {});
    const resume = await call(app, `/api/sends/${s.id}/resume`, { method: 'POST', json: {} });
    expect(resume.status).toBe(409);
    expect(await resume.json()).toMatchObject({ error: { alert: 'cap_unset' } });
  });

  it('moves an address Cloudflare cannot reach for now behind the queue and goes on', async () => {
    await setSending({ cloudflareCap: 10 });
    await insertList('l1', members(3));
    const cf = fakeBinding(bindingError('E_DELIVERY_FAILED'));
    const s = await start({ transactionalConfirmed: true }, { EMAIL: cf.binding });
    await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
    expect(cf.sent.map((m) => (m.to as string[])[0])).toEqual(['p2@example.net', 'p3@example.net', 'p1@example.net']);
    expect((await recipients(s.id)).map((r) => [r.status, r.attempts])).toEqual([
      ['sent', 2],
      ['sent', 1],
      ['sent', 1],
    ]);
  });

  it('pauses after five recipients refused in a row', async () => {
    await setSending({ cloudflareCap: 10 });
    await insertList('l1', members(7));
    const cf = fakeBinding(...Array.from({ length: 5 }, () => bindingError('E_VALIDATION_ERROR')));
    const s = await start({ transactionalConfirmed: true }, { EMAIL: cf.binding });
    await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
    expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: 'send_failed' });
    expect((await recipients(s.id)).map((r) => r.status)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed', 'queued', 'queued']);
    expect(mocks.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ alert: 'send_failed', params: { reason: 'rejected', count: 5 } }));
  });

  it('stops within a slice when the person stops the send; the lease stays with the run', async () => {
    await setSending({ cloudflareCap: 20 });
    await insertList('l1', members(9));
    let n = 0;
    const binding = {
      send: vi.fn(async () => {
        if (++n === 2) await env.DB.prepare("UPDATE sends SET status = 'stopped'").run();
        return { messageId: `cf-${n}@example.com` };
      }),
    } as unknown as SendEmail;
    const s = await start({ transactionalConfirmed: true }, { EMAIL: binding });
    await runSendQueues(testEnv({ EMAIL: binding }), new Date());
    // Read again after every 5 calls: the 6th mail on never left.
    expect(n).toBe(5);
    expect((await recipients(s.id)).map((r) => [r.status, r.attempt_at === null])).toEqual([
      ...Array.from({ length: 5 }, () => ['sent', true]),
      ...Array.from({ length: 4 }, () => ['queued', true]),
    ]);
    expect(await sendRow(s.id)).toMatchObject({ status: 'stopped', lease_until: null });

    // Stop leaves a running slice's lease alone, so a quick resume cannot start a second worker on the send.
    await env.DB.prepare("UPDATE sends SET status = 'sending', lease_until = ? WHERE id = ?").bind(later(60_000).toISOString(), s.id).run();
    const stopped = await call(app, `/api/sends/${s.id}/stop`, { method: 'POST', json: {} });
    expect(stopped.status).toBe(200);
    expect((await sendRow(s.id))?.lease_until).not.toBeNull();
  });

  describe('the plan is checked wherever a send starts or goes on (B1)', () => {
    const PLANS = [
      { name: 'not read', limit: null, alert: 'cloudflare_limits_unknown' },
      { name: 'reported as missing', limit: cfLimit(null), alert: 'cloudflare_limits_unknown' },
      { name: 'Workers Free', limit: cfLimit('verified_only'), alert: 'cf_paid_required' },
    ] as const;
    const paid = () => setSending({ cloudflareLimit: cfLimit('arbitrary') });

    for (const plan of PLANS) {
      it(`resume and retry-failed are refused like a new send when the plan is ${plan.name}`, async () => {
        await insertList('l1', members(3));
        const cf = fakeBinding(bindingError('E_VALIDATION_ERROR'));
        const s = await start({ transactionalConfirmed: true }, { EMAIL: cf.binding });
        await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
        // One refused, one sent, one over the cap of 2: done with a failure to retry and nobody left to resume.
        expect((await recipients(s.id)).map((r) => r.status)).toEqual(['failed', 'sent', 'skipped']);
        await env.DB.prepare("UPDATE sends SET status = 'stopped' WHERE id = ?").bind(s.id).run();
        await env.DB.prepare("UPDATE send_recipients SET status = 'queued', skip_reason = NULL WHERE send_id = ? AND status = 'skipped'").bind(s.id).run();

        await setSending({ cloudflareLimit: plan.limit });
        for (const action of ['resume', 'retry-failed']) {
          const res = await call(app, `/api/sends/${s.id}/${action}`, { method: 'POST', json: {} }, { EMAIL: cf.binding });
          expect(res.status, action).toBe(409);
          expect(await res.json(), action).toMatchObject({ error: { code: 'not_configured', alert: plan.alert } });
        }
        expect(await sendRow(s.id)).toMatchObject({ status: 'stopped' });

        await paid();
        const retried = await call(app, `/api/sends/${s.id}/retry-failed`, { method: 'POST', json: {} }, { EMAIL: cf.binding });
        expect(retried.status).toBe(200);
        expect(await sendRow(s.id)).toMatchObject({ status: 'sending', alert: null });
      });

      it(`a schedule that starts while the plan is ${plan.name} pauses with ${plan.alert} instead of sending`, async () => {
        await insertList('l1', members(2));
        const cf = fakeBinding();
        const s = await start({ transactionalConfirmed: true, at: later(5 * 60_000).toISOString() }, { EMAIL: cf.binding });
        expect(s.status).toBe('scheduled');
        await setSending({ cloudflareLimit: plan.limit });

        await runSendQueues(testEnv({ EMAIL: cf.binding }), later(6 * 60_000));
        expect(cf.sent).toHaveLength(0);
        expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: plan.alert });
        expect((await recipients(s.id)).map((r) => r.status)).toEqual(['queued', 'queued']);
        // Paused at its start, not started and then stopped by the run.
        expect(await env.DB.prepare('SELECT started_at FROM sends WHERE id = ?').bind(s.id).first('started_at')).toBeNull();
        expect(mocks.raiseAlert).toHaveBeenCalledWith(expect.anything(), plan.alert, {});
        // Resuming waits for the plan as well; once read as paid, it goes out.
        expect((await call(app, `/api/sends/${s.id}/resume`, { method: 'POST', json: {} }, { EMAIL: cf.binding })).status).toBe(409);
        await paid();
        expect((await call(app, `/api/sends/${s.id}/resume`, { method: 'POST', json: {} }, { EMAIL: cf.binding })).status).toBe(200);
        await runSendQueues(testEnv({ EMAIL: cf.binding }), later(7 * 60_000));
        expect(cf.sent).toHaveLength(2);
        expect(mocks.resolveAlert).toHaveBeenCalledWith(expect.anything(), 'cloudflare_limits_unknown');
      });

      it(`a running send pauses when the plan is read again as ${plan.name}`, async () => {
        await insertList('l1', members(2));
        const cf = fakeBinding();
        const s = await start({ transactionalConfirmed: true }, { EMAIL: cf.binding });
        await setSending({ cloudflareLimit: plan.limit });
        await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
        expect(cf.sent).toHaveLength(0);
        expect(await sendRow(s.id)).toMatchObject({ status: 'paused', alert: plan.alert });
      });
    }
  });

  it('a Cloudflare call with no answer in time: failed as timeout, never sent again by the queue; retry failed may', async () => {
    await insertList('l1', members(2));
    QUEUE_TIMING.providerTimeoutMs = 50;
    let n = 0;
    const binding = { send: vi.fn(() => new Promise((resolve) => setTimeout(() => resolve({ messageId: `late-${++n}@cf.example.com` }), 400))) } as unknown as SendEmail;
    const s = await start({ transactionalConfirmed: true }, { EMAIL: binding });
    await runSendQueues(testEnv({ EMAIL: binding }), new Date());
    expect(binding.send).toHaveBeenCalledTimes(1);
    // The one called may have gone out: failed 'timeout'. The one not called waits in the queue, unclaimed.
    expect((await recipients(s.id)).map((r) => [r.status, r.error, r.attempt_at !== null])).toEqual([
      ['failed', 'timeout', false],
      ['queued', null, false],
    ]);
    expect((await sendRow(s.id))?.status).toBe('sending');

    const cf = fakeBinding();
    await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
    expect(cf.sent.map((m) => (m as { to: string[] }).to[0])).toEqual(['p2@example.net']);
    expect((await sendRow(s.id))?.status).toBe('done');
    // Only a person queues it again.
    const retried = await call(app, `/api/sends/${s.id}/retry-failed`, { method: 'POST' }, { EMAIL: cf.binding });
    expect(retried.status).toBe(200);
    expect((await recipients(s.id)).map((r) => r.status)).toEqual(['queued', 'sent']);
  });

  it("no carrier call runs past the run's time: calls are cut at the deadline and the rest waits", async () => {
    await insertList('l1', members(2));
    // The run lock is 5 minutes; leave 300 ms of it for carrier calls.
    QUEUE_TIMING.marginMs = 5 * 60_000 - 300;
    const binding = { send: vi.fn(() => new Promise((resolve) => setTimeout(() => resolve({ messageId: 'slow@cf.example.com' }), 5_000))) } as unknown as SendEmail;
    const s = await start({ transactionalConfirmed: true }, { EMAIL: binding });
    const t0 = Date.now();
    await runSendQueues(testEnv({ EMAIL: binding }), new Date());
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(binding.send).toHaveBeenCalledTimes(1);
    expect((await recipients(s.id)).map((r) => [r.status, r.error])).toEqual([
      ['failed', 'timeout'],
      ['queued', null],
    ]);
  });

  it('does not send a claim twice through Cloudflare: a leftover claim is marked failed', async () => {
    await insertList('l1', members(1));
    const cf = fakeBinding();
    const s = await start({ transactionalConfirmed: true }, { EMAIL: cf.binding });
    // A run that died after claiming: the claim and a stale lease are left behind.
    await env.DB.batch([
      env.DB.prepare("UPDATE send_recipients SET attempt_at = '2026-12-17T00:00:00.000Z', attempts = 1 WHERE send_id = ?").bind(s.id),
      env.DB.prepare("UPDATE sends SET lease_until = '2000-01-01T00:00:00.000Z' WHERE id = ?").bind(s.id),
    ]);
    await runSendQueues(testEnv({ EMAIL: cf.binding }), new Date());
    expect(cf.sent).toHaveLength(0);
    expect((await recipients(s.id)).map((r) => [r.status, r.error])).toEqual([['failed', 'interrupted']]);
    expect((await sendRow(s.id))?.status).toBe('done');
  });
});

describe('trackReply', () => {
  async function sentTo(messageId: string | null) {
    await insertList('l1', [{ email: 'kim@example.net', name: 'Kim' }]);
    const s = await start({}, {});
    await env.DB.prepare("UPDATE send_recipients SET status = 'sent', sent_at = ?, message_id = ? WHERE send_id = ?").bind(new Date().toISOString(), messageId, s.id).run();
    return s;
  }
  const reply = async (headers: Record<string, string>) => {
    const stored = await storeIncoming(env, incoming({ from: 'kim@example.net', to: 'news@example.com', headers: { From: 'Kim <kim@example.net>', To: 'news@example.com', Subject: 'Re: Hi', 'Message-ID': `<r${Math.random()}@example.net>`, ...headers } }));
    await trackReply(env, stored);
    return stored;
  };
  const replied = (sendId: string) => env.DB.prepare('SELECT replied_at FROM send_recipients WHERE send_id = ?').bind(sendId).first<{ replied_at: string | null }>();
  const linked = (id: string) => env.DB.prepare('SELECT send_id FROM messages WHERE id = ?').bind(id).first<{ send_id: string | null }>();

  it('marks the recipient replied when the reply references the Message-ID the mail went out with', async () => {
    fakeResend();
    const s = await sentTo('<abc@cf.example.com>');
    const stored = await reply({ 'In-Reply-To': '<abc@cf.example.com>', References: '<abc@cf.example.com>' });
    expect((await replied(s.id))?.replied_at).not.toBeNull();
    expect((await linked(stored.id))?.send_id).toBe(s.id);
  });

  it('ignores a stranger who quotes the Message-ID', async () => {
    fakeResend();
    const s = await sentTo('<abc@cf.example.com>');
    const stored = await storeIncoming(
      env,
      incoming({ from: 'eve@example.org', to: 'news@example.com', headers: { From: 'eve@example.org', To: 'news@example.com', Subject: 'Re: Hi', 'Message-ID': '<eve@example.org>', 'In-Reply-To': '<abc@cf.example.com>' } }),
    );
    await trackReply(env, stored);
    expect((await replied(s.id))?.replied_at).toBeNull();
    expect((await linked(stored.id))?.send_id).toBeNull();
  });

  it('falls back to a recent recipient of a send from the same address when no Message-ID was reported', async () => {
    fakeResend();
    const s = await sentTo(null);
    await reply({ 'In-Reply-To': '<unknown@resend.example.com>' });
    expect((await replied(s.id))?.replied_at).not.toBeNull();
  });

  it('ignores a fresh mail that answers nothing', async () => {
    fakeResend();
    const s = await sentTo(null);
    const stored = await reply({});
    expect((await replied(s.id))?.replied_at).toBeNull();
    expect((await linked(stored.id))?.send_id).toBeNull();
  });
});
