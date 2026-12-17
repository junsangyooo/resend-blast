import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { MailboxSummary } from '@email-blast/api';
import { storeIncoming } from '../src/mail/receive';
import { checkStorage } from '../src/mail/health';
import { api, incoming } from './helpers';

const deliver = (to: string, n = 1) =>
  Promise.all(
    Array.from({ length: n }, (_, i) =>
      storeIncoming(
        env,
        incoming({ from: 'a@sender.example', to, headers: { From: 'a@sender.example', To: to, Subject: `s${i}`, 'Message-ID': `<${crypto.randomUUID()}@sender.example>` } }),
      ),
    ),
  );

async function scenario() {
  await env.DB.prepare("INSERT INTO domains (domain, added_at) VALUES ('example.com', '2026-12-17')").run();
  const [a] = await deliver('help@example.com', 3);
  const [b] = await deliver('sales@example.com', 2);
  await api(`/api/messages/${a!.id}`, { method: 'PATCH', body: JSON.stringify({ read: true }) });
  await api(`/api/messages/${b!.id}`, { method: 'PATCH', body: JSON.stringify({ folder: 'archive' }) });
  return (await (await api('/api/mailbox')).json()) as MailboxSummary;
}

const expected = {
  domains: [{ domain: 'example.com', status: 'active', total: 4, unread: 3 }],
  addresses: [
    { address: 'help@example.com', domain: 'example.com', localPart: 'help', known: false, total: 3, unread: 2 },
    { address: 'sales@example.com', domain: 'example.com', localPart: 'sales', known: false, total: 1, unread: 1 },
  ],
  folders: { inbox: { total: 4, unread: 3 }, sent: { total: 0, unread: 0 }, archive: { total: 1, unread: 1 }, trash: { total: 0, unread: 0 } },
};

describe('GET /api/mailbox (RCV-B2, m14)', () => {
  it('counts from the counters table; a poll with the same ETag gets 304 until something changes', async () => {
    expect(await scenario()).toMatchObject(expected);
    expect(await env.DB.prepare('SELECT SUM(total) AS n FROM mailbox_counts').first()).toEqual({ n: 5 });

    const first = await api('/api/mailbox');
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    const same = await api('/api/mailbox', { headers: { 'If-None-Match': etag } });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe('');
    await deliver('help@example.com');
    const changed = await api('/api/mailbox', { headers: { 'If-None-Match': etag } });
    expect(changed.status).toBe(200);
    expect(((await changed.json()) as MailboxSummary).folders.inbox).toEqual({ total: 5, unread: 4 });
  });

  it('lists registered addresses and at most 50 others, busiest first', async () => {
    await env.DB.prepare("INSERT INTO addresses (address, domain, local_part, created_at) VALUES ('known@example.com', 'example.com', 'known', '2026-12-17')").run();
    for (let i = 0; i < 52; i++) await deliver(`x${String(i).padStart(2, '0')}@example.com`);
    await deliver('busy@example.com', 2);
    const box = (await (await api('/api/mailbox')).json()) as MailboxSummary;
    const others = box.addresses.filter((a) => !a.known);
    expect(others).toHaveLength(50);
    expect(others.map((a) => a.address)).toContain('busy@example.com');
    expect(box.addresses.find((a) => a.address === 'known@example.com')).toMatchObject({ known: true, total: 0 });
  });

  it('raises storage_near_full at 80 % of R2 (raw mail bytes from the counters) and resolves it below', async () => {
    await env.DB.prepare('DELETE FROM alerts').run();
    await env.DB.prepare("INSERT OR REPLACE INTO mailbox_counts (folder, our_addr, direction, our_domain, total, unread, bytes) VALUES ('archive', 'big@example.com', 'in', 'example.com', 1, 0, ?)")
      .bind(9 * 1024 ** 3)
      .run();
    await checkStorage(env);
    const row = await env.DB.prepare("SELECT active, params FROM alerts WHERE code = 'storage_near_full'").first<{ active: number; params: string }>();
    expect(row!.active).toBe(1);
    expect(JSON.parse(row!.params)).toMatchObject({ store: 'R2', percent: 90 });
    await env.DB.prepare("DELETE FROM mailbox_counts WHERE our_addr = 'big@example.com'").run();
    await checkStorage(env);
    expect(await env.DB.prepare("SELECT active FROM alerts WHERE code = 'storage_near_full'").first()).toEqual({ active: 0 });
  });
});
