import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Limits, ListMember, ListSummary, Page, SendDetail, SendPreview, SendRecipient, SendSummary, Suppression } from '@email-blast/api';
import { app } from '../src/app';
import { sha256Hex } from '../src/lib/ids';
import { addSenderDomain, call as callApp, cfLimit, fakeResend, insertList, insertTemplate, members, resetBulk, setSending } from './sends-helpers';

const call = (path: string, init: RequestInit & { json?: unknown } = {}, extra: Partial<Env> = {}, token?: string | null) =>
  callApp(app, path, init, extra, token === undefined ? undefined : token);
const post = (path: string, json: unknown, token?: string) => call(path, { method: 'POST', json }, {}, token);

async function agentToken(scopes: string[]): Promise<string> {
  const token = `agent-${scopes.join('-') || 'none'}`;
  await env.DB.prepare('INSERT INTO api_tokens (id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(token, token, await sha256Hex(token), JSON.stringify(scopes), '2026-12-17T00:00:00.000Z')
    .run();
  return token;
}
const audits = (action: string) => env.DB.prepare('SELECT actor, target, detail FROM audit_log WHERE action = ?').bind(action).all<{ actor: string; target: string; detail: string }>().then((r) => r.results);

beforeEach(async () => {
  await resetBulk();
  await addSenderDomain('resend');
  await setSending({ mode: 'resend', resendPlan: { daily: 100, monthly: 3000 } });
  await insertTemplate();
});
afterEach(() => vi.unstubAllGlobals());

describe('lists and members', () => {
  it('creates, renames, fills, searches, pages, trims and deletes a list', async () => {
    const created = await post('/api/lists', { name: 'Customers' });
    expect(created.status).toBe(201);
    const list = await created.json<ListSummary>();
    expect(list).toMatchObject({ name: 'Customers', memberCount: 0 });

    const renamed = await call(`/api/lists/${list.id}`, { method: 'PUT', json: { name: 'Clients' } });
    expect((await renamed.json<ListSummary>()).name).toBe('Clients');

    const add = await post(`/api/lists/${list.id}/members`, {
      mode: 'add',
      members: [
        { email: ' Kim@Example.NET ', name: 'Kim', fields: { company: 'Example Co' } },
        { email: 'lee@example.net' },
        { email: 'park@example.org', name: 'Park' },
      ],
    });
    expect((await add.json<ListSummary>()).memberCount).toBe(3);
    // Upsert keeps a known name when the new row has none, and replaces fields when given.
    await post(`/api/lists/${list.id}/members`, { mode: 'add', members: [{ email: 'kim@example.net', fields: { company: 'Other' } }] });

    const page1 = await (await call(`/api/lists/${list.id}/members?limit=2`)).json<Page<ListMember>>();
    expect(page1.items.map((m) => m.email)).toEqual(['kim@example.net', 'lee@example.net']);
    expect(page1.items[0]).toMatchObject({ name: 'Kim', fields: { company: 'Other' } });
    const page2 = await (await call(`/api/lists/${list.id}/members?limit=2&cursor=${page1.nextCursor}`)).json<Page<ListMember>>();
    expect(page2).toMatchObject({ items: [{ email: 'park@example.org' }], nextCursor: null });
    const found = await (await call(`/api/lists/${list.id}/members?q=par`)).json<Page<ListMember>>();
    expect(found.items.map((m) => m.email)).toEqual(['park@example.org']);
    // LIKE wildcards in the search are literal.
    expect((await (await call(`/api/lists/${list.id}/members?q=%25`)).json<Page<ListMember>>()).items).toEqual([]);

    const removed = await post(`/api/lists/${list.id}/members/remove`, { emails: ['LEE@example.net'] });
    expect((await removed.json<ListSummary>()).memberCount).toBe(2);
    const replaced = await post(`/api/lists/${list.id}/members`, { mode: 'replace', members: [{ email: 'new@example.net' }] });
    expect((await replaced.json<ListSummary>()).memberCount).toBe(1);

    expect((await call('/api/lists').then((r) => r.json<ListSummary[]>())).map((l) => l.name)).toEqual(['Clients']);
    expect((await call(`/api/lists/${list.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/api/lists/${list.id}/members`)).status).toBe(404);
    expect((await audits('list.replace'))[0]).toMatchObject({ actor: 'app', target: list.id });
  });

  it('refuses bad member rows with the contract error body', async () => {
    await insertList('l1', []);
    const res = await post('/api/lists/l1/members', { mode: 'add', members: [{ email: 'not-an-address' }] });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'invalid', message: 'members[0].email is not an email address' } });
    expect((await post('/api/lists/l1/members', { mode: 'merge', members: [] })).status).toBe(400);
    expect((await post('/api/lists/nope/members', { mode: 'add', members: [] })).status).toBe(404);
  });

  it('needs the lists scope to write and read to look', async () => {
    const reader = await agentToken(['read']);
    expect((await post('/api/lists', { name: 'X' }, reader)).status).toBe(403);
    expect((await call('/api/lists', {}, {}, reader)).status).toBe(200);
    const writer = await agentToken(['lists']);
    const made = await post('/api/lists', { name: 'X' }, writer);
    expect(made.status).toBe(201);
    // Erasing a whole list is admin: the lists scope edits members, it does not delete lists.
    const { id } = await made.json<ListSummary>();
    expect((await call(`/api/lists/${id}`, { method: 'DELETE' }, {}, writer)).status).toBe(403);
    expect((await call(`/api/lists/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await call('/api/lists', {}, {}, null)).status).toBe(401);
  });
});

describe('suppressions', () => {
  it('adds, lists, keeps the more severe reason and removes with admin only', async () => {
    const added = await post('/api/suppressions', { email: 'Kim@Example.net' });
    expect(added.status).toBe(201);
    expect(await added.json<Suppression>()).toMatchObject({ email: 'kim@example.net', reason: 'manual', source: 'app' });
    await post('/api/suppressions', { email: 'kim@example.net', reason: 'complaint' });
    await post('/api/suppressions', { email: 'kim@example.net', reason: 'unsubscribe' });
    await post('/api/suppressions', { email: 'lee@example.net', reason: 'bounce' });
    expect((await post('/api/suppressions', { email: 'x@example.net', reason: 'spam' })).status).toBe(400);

    const page = await (await call('/api/suppressions?limit=1')).json<Page<Suppression>>();
    expect(page.items).toHaveLength(1);
    const rest = await (await call(`/api/suppressions?limit=1&cursor=${page.nextCursor}`)).json<Page<Suppression>>();
    expect(new Set([...page.items, ...rest.items].map((s) => `${s.email}:${s.reason}`))).toEqual(new Set(['kim@example.net:complaint', 'lee@example.net:bounce']));
    expect((await (await call('/api/suppressions?q=lee')).json<Page<Suppression>>()).items.map((s) => s.email)).toEqual(['lee@example.net']);

    const lists = await agentToken(['lists']);
    expect((await call('/api/suppressions/lee%40example.net', { method: 'DELETE' }, {}, lists)).status).toBe(403);
    expect((await call('/api/suppressions/lee%40example.net', { method: 'DELETE' })).status).toBe(200);
    expect((await call('/api/suppressions/lee%40example.net', { method: 'DELETE' })).status).toBe(404);
  });

  it('adds and looks up many addresses in one call', async () => {
    await post('/api/suppressions', { email: 'kim@example.net', reason: 'complaint' });
    const lists = await agentToken(['lists']);
    const added = await post('/api/suppressions/batch', { emails: [' Kim@Example.net', 'lee@example.net', 'LEE@example.net', 'park@example.org'], reason: 'unsubscribe' }, lists);
    expect(added.status, await added.clone().text()).toBe(200);
    // Kim keeps the more severe complaint; Lee is counted once.
    expect(await added.json()).toEqual({ received: 3, added: 2 });
    expect((await post('/api/suppressions/batch', { emails: ['ok@example.net', 'nope'] }, lists)).status).toBe(400);
    expect((await post('/api/suppressions/batch', { emails: Array.from({ length: 10_001 }, (_, i) => `a${i}@example.net`) })).status).toBe(400);
    expect((await audits('suppression.add_many'))[0]).toMatchObject({ actor: expect.stringContaining('agent') });

    const reader = await agentToken(['read']);
    const found = await post('/api/suppressions/lookup', { emails: ['KIM@example.net', 'park@example.org', 'none@example.net'] }, reader);
    expect((await found.json<Suppression[]>()).map((s) => [s.email, s.reason])).toEqual([
      ['kim@example.net', 'complaint'],
      ['park@example.org', 'unsubscribe'],
    ]);
    expect((await post('/api/suppressions/batch', { emails: ['x@example.net'] }, reader)).status).toBe(403);
  });
});

describe('send preview', () => {
  it('counts duplicates, suppressions, prior recipients, invalid extras and the cap', async () => {
    await setSending({ resendPlan: { daily: 3, monthly: 3000 } });
    await insertList('l1', [...members(4), { email: 'x1@example.org', name: null }]);
    await insertList('l2', [{ email: 'p1@example.net', name: 'Dup' }, { email: 'p4@example.net' }]);
    await insertList('ex', [{ email: 'p4@example.net' }]);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO suppressions (email, reason, created_at) VALUES ('p2@example.net', 'bounce', '2026-12-17T00:00:00.000Z')"),
      env.DB.prepare(
        "INSERT INTO sends (id, name, template_id, subject, html, text, from_addr, list_ids, mode, status, created_at) VALUES ('old', 'Old', 'tpl1', 's', 'h', 't', 'news@example.com', '[]', 'resend', 'done', '2026-12-01T00:00:00.000Z')",
      ),
      env.DB.prepare("INSERT INTO send_recipients (send_id, email, status) VALUES ('old', 'p3@example.net', 'sent')"),
    ]);
    await env.DB.prepare("UPDATE templates SET subject = 'Hi {{name}}'").run();

    const res = await post('/api/sends/preview', {
      templateId: 'tpl1',
      purpose: 'notice',
      listIds: ['l1', 'l2'],
      excludeListIds: ['ex'],
      extra: [{ email: 'extra@example.org', name: 'Extra' }, { email: 'broken' }],
      excludeEmails: ['P5@example.net'],
      from: 'news@example.com',
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const p = await res.json<SendPreview>();
    // Entries: extra (1) + invalid (1) + l1 minus p4 (4) + l2 minus p4 (1) = 7; unique eligible: extra, p1, x1.
    expect(p).toMatchObject({
      total: 7,
      willSend: 3,
      skipped: { suppressed: 1, duplicate: 1, invalid: 1, prior: 1, overCap: 0 },
      remainingToday: 3,
      mode: 'resend',
      alreadyReceived: 1,
    });
    expect(p.total).toBe(p.willSend + Object.values(p.skipped).reduce((a, b) => a + b, 0));
    expect(p.warnings).toEqual(['already_received', 'blank_name']);
    expect(p.flagged).toEqual([
      { email: 'broken', reason: 'invalid' },
      { email: 'p2@example.net', reason: 'suppressed' },
      { email: 'p3@example.net', reason: 'prior' },
    ]);

    // Without the prior skip the earlier recipient is sent again, and the cap now trims one.
    const again = await (await post('/api/sends/preview', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com', skipPriorRecipients: false })).json<SendPreview>();
    expect(again).toMatchObject({ willSend: 3, skipped: { prior: 0, overCap: 1, suppressed: 1 } });
    expect(again.warnings).toContain('over_cap');
  });

  it('asks for the transactional confirmation in Cloudflare mode and warns about the cap and plan', async () => {
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none'").run();
    await setSending({
      mode: 'cloudflare',
      cloudflareCap: 500,
      cloudflareLimit: { daily: 100, quota: { unit: 'day', value: 100 }, sent: 0, resetsAt: null, recipientMode: 'verified_only', fetchedAt: '2026-12-17T00:00:00.000Z' },
    });
    await insertList('l1', members(1));
    const p = await (await post('/api/sends/preview', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' })).json<SendPreview>();
    expect(p).toMatchObject({ mode: 'cloudflare', remainingToday: 100 });
    expect(p.warnings).toEqual(['transactional_required', 'cap_over_limit', 'cf_paid_required']);
  });

  it('refuses senders off our sending domains and a workspace without a carrier', async () => {
    await insertList('l1', members(1));
    const res = await post('/api/sends/preview', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'someone@example.org' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'invalid', alert: 'sender_unregistered' } });
    await setSending({ mode: 'none' });
    const none = await post('/api/sends/preview', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' });
    expect(none.status).toBe(409);
    expect(await none.json()).toMatchObject({ error: { code: 'not_configured', alert: 'sending_not_configured' } });
    expect((await post('/api/sends/preview', { templateId: 'tpl1', purpose: 'notice', listIds: ['missing'], from: 'news@example.com' })).status).toBe(404);
  });
});

describe('sends', () => {
  it('starts now: snapshots content with the unsubscribe line, copies recipients, caps to today', async () => {
    await setSending({ resendPlan: { daily: 2, monthly: 3000 } });
    await insertList('l1', members(3));
    const res = await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com', name: 'December news' });
    expect(res.status, await res.clone().text()).toBe(201);
    const s = await res.json<SendSummary>();
    expect(s).toMatchObject({ name: 'December news', status: 'sending', mode: 'resend', counts: { total: 3, queued: 2, skipped: 1 } });

    const detail = await (await call(`/api/sends/${s.id}`)).json<SendDetail>();
    expect(detail.html).toContain('%%UNSUB_URL%%');
    expect(detail.text).toContain('%%UNSUB_URL%%');
    expect(detail).toMatchObject({ listIds: ['l1'], fromName: 'Example News', timezone: 'UTC' });

    const recips = await (await call(`/api/sends/${s.id}/recipients?status=skipped`)).json<Page<SendRecipient>>();
    expect(recips.items).toMatchObject([{ email: 'p3@example.net', skipReason: 'over_cap' }]);
    const page = await (await call(`/api/sends/${s.id}/recipients?limit=1`)).json<Page<SendRecipient>>();
    expect(page.items[0].email).toBe('p1@example.net');
    expect((await (await call(`/api/sends/${s.id}/recipients?limit=1&cursor=${page.nextCursor}`)).json<Page<SendRecipient>>()).items[0].email).toBe('p2@example.net');

    // A double click is refused.
    expect((await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' })).status).toBe(409);
    expect((await audits('send.start'))[0]).toMatchObject({ actor: 'app', target: s.id });
  });

  it('refuses the same request twice, also when both arrive together, but not the same template to other people', async () => {
    await insertList('l1', members(2));
    const body = { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' };
    const [a, b] = await Promise.all([post('/api/sends', body), post('/api/sends', body)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const { n } = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sends').first<{ n: number }>())!;
    expect(n).toBe(1);
    expect(await audits('send.start')).toHaveLength(1);
    // Another extra address (or another list) is another send.
    const other = await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: [], extra: [{ email: 'solo@example.net' }], from: 'news@example.com' });
    expect(other.status, await other.clone().text()).toBe(201);
  });

  it('needs a purpose and shapes subject and footer by it', async () => {
    await insertList('l1', members(1));
    const base = { templateId: 'tpl1', listIds: ['l1'], from: 'news@example.com' };
    for (const purpose of [undefined, 'promo']) {
      const res = await post('/api/sends/preview', { ...base, purpose });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'invalid' } });
      expect((await post('/api/sends', { ...base, purpose })).status).toBe(400);
    }

    const ad = await (await post('/api/sends', { ...base, purpose: 'ad', name: 'Ad' })).json<SendSummary>();
    expect(ad).toMatchObject({ purpose: 'ad', subject: '(광고) Hi {{name}}' });
    const adDetail = await (await call(`/api/sends/${ad.id}`)).json<SendDetail>();
    expect(adDetail.purpose).toBe('ad');
    expect(adDetail.html).toContain('data-eb-unsub-footer="ad"');
    expect(adDetail.html).toContain('광고성 정보');
    expect(adDetail.text).toContain('광고성 정보');
    expect(adDetail.text).toContain('%%UNSUB_URL%%');
    expect(JSON.parse((await audits('send.start'))[0].detail)).toMatchObject({ purpose: 'ad' });

    await insertTemplate('tpl3');
    const notice = await (await post('/api/sends', { ...base, templateId: 'tpl3', purpose: 'notice' })).json<SendSummary>();
    expect(notice).toMatchObject({ purpose: 'notice', subject: 'Hi {{name}}' });
    const noticeDetail = await (await call(`/api/sends/${notice.id}`)).json<SendDetail>();
    expect(noticeDetail.html).toContain('data-eb-unsub-footer="notice"');
    expect(noticeDetail.html).toContain('%%UNSUB_URL%%');
    expect(noticeDetail.html).not.toContain('광고');
    expect(noticeDetail.text).not.toContain('광고');
    expect((await (await call('/api/sends')).json<Page<SendSummary>>()).items.map((x) => x.purpose).sort()).toEqual(['ad', 'notice']);
  });

  it('refuses advertising mail in Cloudflare mode: it needs Resend', async () => {
    await insertList('l1', members(1));
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none'").run();
    await setSending({ mode: 'cloudflare', cloudflareCap: 10, cloudflareLimit: cfLimit('arbitrary') });
    const body = { templateId: 'tpl1', listIds: ['l1'], from: 'news@example.com', transactionalConfirmed: true };
    for (const path of ['/api/sends/preview', '/api/sends']) {
      const res = await post(path, { ...body, purpose: 'ad' });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: 'not_configured', alert: 'ad_needs_resend' } });
    }
    expect((await post('/api/sends/preview', { ...body, purpose: 'notice' })).status).toBe(200);
    expect((await post('/api/sends', { ...body, purpose: 'notice' })).status).toBe(201);
  });

  it('schedules within 1 minute to 90 days, and cancels', async () => {

    await insertList('l1', members(2));
    const body = { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com', timezone: 'Asia/Seoul' };
    expect((await post('/api/sends', { ...body, at: new Date(Date.now() + 10_000).toISOString() })).status).toBe(400);
    expect((await post('/api/sends', { ...body, at: new Date(Date.now() + 91 * 86_400_000).toISOString() })).status).toBe(400);
    expect((await post('/api/sends', { ...body, at: '2026-12-31 09:00' })).status).toBe(400);
    expect((await post('/api/sends', { ...body, timezone: 'Mars/Base' })).status).toBe(400);

    const at = new Date(Date.now() + 3_600_000).toISOString();
    const s = await (await post('/api/sends', { ...body, at })).json<SendSummary>();
    expect(s).toMatchObject({ status: 'scheduled', scheduledAt: at, counts: { queued: 2 } });
    expect((await call(`/api/sends/${s.id}`).then((r) => r.json<SendDetail>())).timezone).toBe('Asia/Seoul');
    expect((await post(`/api/sends/${s.id}/stop`, {})).status).toBe(409);

    const canceled = await (await post(`/api/sends/${s.id}/cancel`, {})).json<SendSummary>();
    expect(canceled).toMatchObject({ status: 'stopped', counts: { queued: 0, skipped: 2 } });
    const rows = await (await call(`/api/sends/${s.id}/recipients`)).json<Page<SendRecipient>>();
    expect(rows.items.map((r) => r.skipReason)).toEqual(['canceled', 'canceled']);
    expect((await post(`/api/sends/${s.id}/resume`, {})).status).toBe(409);
  });

  it('stops and resumes a running send; lists sends newest first', async () => {
    await insertList('l1', members(2));
    const first = await (await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' })).json<SendSummary>();
    expect((await (await post(`/api/sends/${first.id}/stop`, {})).json<SendSummary>()).status).toBe('stopped');
    expect((await (await post(`/api/sends/${first.id}/resume`, {})).json<SendSummary>()).status).toBe('sending');

    await insertTemplate('tpl2');
    const second = await (await post('/api/sends', { templateId: 'tpl2', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' })).json<SendSummary>();
    const page = await (await call('/api/sends?limit=1')).json<Page<SendSummary>>();
    expect(page.items.map((s) => s.id)).toEqual([second.id]);
    const next = await (await call(`/api/sends?limit=1&cursor=${page.nextCursor}`)).json<Page<SendSummary>>();
    expect(next).toMatchObject({ items: [{ id: first.id, counts: { total: 2, queued: 2 } }], nextCursor: null });
    expect((await (await call('/api/sends?status=stopped')).json<Page<SendSummary>>()).items).toEqual([]);
  });

  it('needs the confirmation and a cap in Cloudflare mode, and the unsubscribe secret always', async () => {
    await insertList('l1', members(1));
    const body = { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' };
    expect((await call('/api/sends', { method: 'POST', json: body }, { UNSUBSCRIBE_SECRET: undefined })).status).toBe(409);

    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none'").run();
    // A paid plan whose daily quota Cloudflare has not resolved yet: no bound without my cap.
    await setSending({ mode: 'cloudflare', cloudflareLimit: cfLimit('arbitrary', null) });
    expect((await post('/api/sends', body)).status).toBe(400);
    const noCap = await post('/api/sends', { ...body, transactionalConfirmed: true });
    expect(noCap.status).toBe(409);
    expect(await noCap.json()).toMatchObject({ error: { code: 'not_configured', alert: 'cap_unset' } });
    await setSending({ cloudflareCap: 10 });
    expect((await post('/api/sends', { ...body, transactionalConfirmed: true })).status).toBe(201);
  });

  it('refuses a Cloudflare bulk send while the plan is unknown or Workers Free; a paid plan starts', async () => {
    await insertList('l1', members(1));
    await env.DB.prepare("UPDATE domains SET cf_sending = 'ready', resend_status = 'none'").run();
    await setSending({ mode: 'cloudflare', cloudflareCap: 10, cloudflareLimit: null });
    const body = { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com', transactionalConfirmed: true };
    const later = { ...body, at: new Date(Date.now() + 3_600_000).toISOString() };
    const refusal = async (json: unknown) => {
      const res = await post('/api/sends', json);
      return { status: res.status, body: await res.json() };
    };

    // Limits never read (or read without a recipient mode): unknown is not taken as paid, now or scheduled.
    for (const limit of [null, cfLimit(null)]) {
      await setSending({ cloudflareLimit: limit });
      for (const json of [body, later]) {
        expect(await refusal(json)).toMatchObject({ status: 409, body: { error: { code: 'not_configured', alert: 'cloudflare_limits_unknown' } } });
      }
    }

    // Workers Free: only verified addresses receive, so a bulk send cannot go out.
    await setSending({ cloudflareLimit: cfLimit('verified_only') });
    for (const json of [body, later]) {
      expect(await refusal(json)).toMatchObject({ status: 409, body: { error: { code: 'not_configured', alert: 'cf_paid_required' } } });
    }
    // The preview still answers, with the plan in its warnings (the screen locks on it); nothing was created.
    const preview = await post('/api/sends/preview', body);
    expect(preview.status).toBe(200);
    expect((await preview.json<SendPreview>()).warnings).toContain('cf_paid_required');
    expect((await (await call('/api/sends')).json<Page<SendSummary>>()).items).toEqual([]);

    await setSending({ cloudflareLimit: cfLimit('arbitrary') });
    const paid = await post('/api/sends', body);
    expect(paid.status).toBe(201);
    expect(await paid.json<SendSummary>()).toMatchObject({ mode: 'cloudflare', status: 'sending', counts: { queued: 1 } });
  });

  it('refuses a start when today is used up, and a send with nobody left', async () => {
    await setSending({ resendPlan: { daily: 1, monthly: 3000 } });
    await insertList('l1', members(1));
    await env.DB.prepare("INSERT INTO send_counts (day, mode, count) VALUES (?, 'resend', 1)").bind(new Date().toISOString().slice(0, 10)).run();
    const used = await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' });
    expect(used.status).toBe(429);
    expect(await used.json()).toMatchObject({ error: { code: 'rate_limited', alert: 'resend_limit' } });
    expect((await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: [], from: 'news@example.com' })).status).toBe(400);
  });

  it('needs the send scope', async () => {
    await insertList('l1', members(1));
    const reader = await agentToken(['read', 'lists']);
    expect((await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' }, reader)).status).toBe(403);
    expect((await post('/api/sends/preview', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' }, reader)).status).toBe(403);
  });

  it('writes the footer in the workspace language and names the sender of ad mail', async () => {
    await insertList('l1', members(1));
    await setSending({}, { workspace: { language: 'en' }, brand: { companyName: 'Acme', postalAddress: '1 Main St, Seoul', contactEmail: 'help@acme.test' } });
    const base = { templateId: 'tpl1', listIds: ['l1'], from: 'news@example.com' };
    const ad = await (await post('/api/sends', { ...base, purpose: 'ad' })).json<SendSummary>();
    const detail = await (await call(`/api/sends/${ad.id}`)).json<SendDetail>();
    expect(detail.html).toContain('This email is an advertisement');
    expect(detail.html).not.toContain('광고성');
    expect(detail.html).toContain('From: Acme · 1 Main St, Seoul · help@acme.test');
    expect(detail.text).toContain('From: Acme · 1 Main St, Seoul · help@acme.test');
    expect(detail.subject).toBe('(광고) Hi {{name}}');
  });
});

describe('limits', () => {
  it('reports the Resend plan bars and delivery rates', async () => {
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("INSERT INTO send_counts (day, mode, count) VALUES (?, 'resend', 7)").bind(day).run();
    const l = await (await call('/api/limits')).json<Limits>();
    expect(l.mode).toBe('resend');
    expect(l.bars.map((b) => [b.kind, b.used, b.limit, b.limitSource])).toEqual([
      ['resend_daily', 7, 100, 'user'],
      ['resend_monthly', 7, 3000, 'user'],
    ]);
    expect(l.rates).toEqual({ bounce: 0, complaint: 0, sample: 0, tracked: true });
  });

  it("reports Cloudflare's limit and the cap, counting Cloudflare's own number while its window lasts", async () => {
    await setSending({
      mode: 'cloudflare',
      cloudflareCap: 50,
      cloudflareLimit: { daily: 100, quota: { unit: 'day', value: 100 }, sent: 12, resetsAt: new Date(Date.now() + 3_600_000).toISOString(), recipientMode: 'arbitrary', fetchedAt: '2026-12-17T00:00:00.000Z' },
    });
    const l = await (await call('/api/limits')).json<Limits>();
    expect(l).toMatchObject({ mode: 'cloudflare', cap: 50 });
    expect(l.bars.map((b) => [b.kind, b.used, b.limit, b.limitSource])).toEqual([
      ['cloudflare_daily', 12, 100, 'provider'],
      ['cloudflare_cap', 12, 50, 'user'],
    ]);
  });

  it('computes bounce and complaint rates over the last 30 days', async () => {
    await insertList('l1', members(60));
    fakeResend();
    const s = await (await post('/api/sends', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com' })).json<SendSummary>();
    await env.DB.batch([
      env.DB.prepare("UPDATE send_recipients SET status = 'sent' WHERE send_id = ?").bind(s.id),
      env.DB.prepare("UPDATE send_recipients SET bounced_at = '2026-12-17T00:00:00.000Z', bounce_type = 'permanent' WHERE send_id = ? AND email IN ('p1@example.net', 'p2@example.net', 'p3@example.net')").bind(s.id),
      // A full mailbox is not a bad address: it does not count.
      env.DB.prepare("UPDATE send_recipients SET bounced_at = '2026-12-17T00:00:00.000Z', bounce_type = 'transient' WHERE send_id = ? AND email = 'p4@example.net'").bind(s.id),
    ]);
    const l = await (await call('/api/limits')).json<Limits>();
    expect(l.rates).toEqual({ bounce: 0.05, complaint: 0, sample: 60, tracked: true });
    const p = await (await post('/api/sends/preview', { templateId: 'tpl1', purpose: 'notice', listIds: ['l1'], from: 'news@example.com', skipPriorRecipients: false })).json<SendPreview>();
    expect(p.warnings).toContain('bounce_rate_high');

    // Cloudflare reports no bounces: its sends do not dilute the rate, and the mode says it is not tracked.
    await env.DB.prepare("UPDATE sends SET mode = 'cloudflare' WHERE id = ?").bind(s.id).run();
    await setSending({ mode: 'cloudflare', cloudflareCap: 50 });
    const cf = await (await call('/api/limits')).json<Limits>();
    expect(cf.rates).toEqual({ bounce: 0, complaint: 0, sample: 0, tracked: false });
  });
});
