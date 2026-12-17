import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '@email-blast/api';
import { SECRET, STATE } from '../src/index.ts';
import { createFakes, provisionAll, WORKER_URL } from './setup-fakes.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function ready() {
  const f = createFakes();
  await provisionAll(f);
  return f;
}
const config = async (f: Awaited<ReturnType<typeof ready>>) => (await (await f.req('/app-config')).json()) as AppConfig;

describe('/api/* proxy', () => {
  it('passes If-None-Match and ETag through: an unchanged mailbox is a 304 with no body', async () => {
    const f = await ready();
    const first = await f.req('/api/mailbox');
    expect(first.status).toBe(200);
    expect(first.headers.get('etag')).toBe('W/"1"');
    expect(first.headers.get('set-cookie')).toBeNull();
    expect(((await first.json()) as { folders: { inbox: { unread: number } } }).folders.inbox.unread).toBe(1);

    const same = await f.req('/api/mailbox', { headers: { 'If-None-Match': 'W/"1"' } });
    expect(same.status).toBe(304);
    expect(same.headers.get('etag')).toBe('W/"1"');
    expect(await same.text()).toBe('');
    expect(f.to(new URL(WORKER_URL).host, '/api/mailbox').at(-1)!.headers.get('if-none-match')).toBe('W/"1"');

    f.worker.mailboxTag = 'W/"2"';
    const changed = await f.req('/api/mailbox', { headers: { 'If-None-Match': 'W/"1"' } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).toBe('W/"2"');
  });
});

describe('a device revoked from another one', () => {
  it('/app-config reports it after the Worker refuses the token; a good answer clears it', async () => {
    const f = await ready();
    expect((await config(f)).deviceRevoked).toBe(false);
    const token = (await f.deps.secrets.get(SECRET.workerToken))!;
    f.worker.revoked.push(token);
    expect((await f.req('/api/mailbox')).status).toBe(401);
    expect((await config(f)).deviceRevoked).toBe(true);

    f.worker.revoked.length = 0;
    expect((await f.req('/api/mailbox')).status).toBe(200);
    expect((await config(f)).deviceRevoked).toBe(false);
  });

  it('Reconnect: a new token with its own device row; the revoked row stays revoked', async () => {
    const f = await ready();
    const db = f.cf.database('email-blast')!;
    const old = (await f.deps.secrets.get(SECRET.workerToken))!;
    db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE token_hash = ?').run('2026-12-17T00:00:00.000Z', sha256(old));
    f.worker.revoked.push(old);
    await f.req('/api/mailbox');
    expect((await config(f)).deviceRevoked).toBe(true);

    const res = await f.req('/host/setup/device', { body: {} });
    expect(res.status).toBe(200);
    const next = (await f.deps.secrets.get(SECRET.workerToken))!;
    expect(next).not.toBe(old);
    expect(await res.text()).not.toContain(next);
    expect((await config(f)).deviceRevoked).toBe(false);
    const rows = db.prepare("SELECT token_hash, revoked_at FROM api_tokens WHERE kind = 'device' ORDER BY created_at, id").all() as { token_hash: string; revoked_at: string | null }[];
    expect(rows.find((r) => r.token_hash === sha256(old))!.revoked_at).not.toBeNull();
    expect(rows.find((r) => r.token_hash === sha256(next))!.revoked_at).toBeNull();
    expect((await f.req('/api/mailbox')).status).toBe(200);
  });

  it('Reconnect needs a finished setup, and a server whose Worker token comes from its environment cannot', async () => {
    const f = createFakes();
    expect((await f.req('/host/setup/device', { body: {} })).status).toBe(409);

    const g = await ready();
    g.deps.worker = { url: WORKER_URL, token: 'env-token' };
    const res = await g.req('/host/setup/device', { body: {} });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_configured');
  });

  it('a new WORKER_TOKEN ends the state without a request: the refused token is no longer in use', async () => {
    const f = await ready();
    const token = (await f.deps.secrets.get(SECRET.workerToken))!;
    f.deps.worker = { url: WORKER_URL, token };
    f.worker.revoked.push(token);
    await f.req('/api/mailbox');
    expect((await config(f)).deviceRevoked).toBe(true);
    // Only a fingerprint is kept, never the token.
    expect(await f.deps.state.get(STATE.deviceRevoked)).not.toContain(token);
    // The operator replaces the token and restarts (the screen makes no /api call while it shows the state).
    f.deps.worker = { url: WORKER_URL, token: 'replaced-token' };
    expect((await config(f)).deviceRevoked).toBe(false);
  });
});
