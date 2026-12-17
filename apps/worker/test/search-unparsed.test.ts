import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { MessagePage } from '@email-blast/api';
import { storeIncoming } from '../src/mail/receive';
import { api, incoming } from './helpers';

const TO = 'unparsed-search@example.com';
const deliver = (subject: string) =>
  storeIncoming(
    env,
    incoming({ from: 'a@sender.example', to: TO, headers: { From: 'a@sender.example', To: TO, Subject: subject, 'Message-ID': `<${crypto.randomUUID()}@sender.example>` } }),
  );
const list = async (q: string) => (await (await api(`/api/messages?address=${TO}&${q}`)).json()) as MessagePage;
const parse = (id: string, preview: string, hasAttachments: boolean) =>
  api(`/api/messages/${id}/parsed`, { method: 'POST', body: JSON.stringify({ preview, hasAttachments, attachments: [] }) });

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM messages WHERE our_addr = ?').bind(TO).run();
});

describe('search over mail no client has parsed', () => {
  it('counts what a body search could not see, on the first page only', async () => {
    const parsed = await deliver('Lab notes');
    const unseen = await Promise.all([deliver('Order 1'), deliver('Order 2')]);
    const bySubject = await deliver('zebrafish in the subject');
    expect((await parse(parsed.id, 'about zebrafish', false)).status).toBe(200);

    const page = await list('q=zebrafish&limit=1');
    expect(page.items.map((m) => m.id)).toEqual([bySubject.id]);
    // The two unparsed orders may hold the word in their body; the subject match is in the results already.
    expect(page.unparsed).toBe(2);
    expect((await list(`q=zebrafish&cursor=${encodeURIComponent(page.nextCursor!)}`)).unparsed).toBeUndefined();
    expect((await list('q=nothing-like-this')).unparsed).toBe(3);
    expect((await list('')).unparsed).toBeUndefined();

    const todo = await list('unparsed=1');
    expect(todo.items.map((m) => m.id).sort()).toEqual([...unseen.map((m) => m.id), bySubject.id].sort());
  });

  it('counts mail whose attachments are not known yet, not mail known to have none', async () => {
    const [known, unknown] = await Promise.all([deliver('plain'), deliver('mystery')]);
    await env.DB.prepare('UPDATE messages SET has_attachments = NULL WHERE id = ?').bind(unknown.id).run();
    await env.DB.prepare('UPDATE messages SET has_attachments = 0 WHERE id = ?').bind(known.id).run();
    const page = await list('attachments=1');
    expect(page.items).toEqual([]);
    expect(page.unparsed).toBe(1);
  });
});
