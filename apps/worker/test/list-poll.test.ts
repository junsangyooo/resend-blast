import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { MessagePage } from '@email-blast/api';
import { listMessages } from '../src/mail/queries';
import { storeIncoming } from '../src/mail/receive';
import { api, incoming } from './helpers';

const TO = 'list-poll@example.com';
const deliver = (subject: string) =>
  storeIncoming(
    env,
    incoming({ from: 'a@sender.example', to: TO, headers: { From: 'a@sender.example', To: TO, Subject: subject, 'Message-ID': `<${crypto.randomUUID()}@sender.example>` } }),
  );
const list = async (q: string) => (await (await api(`/api/messages?address=${TO}&${q}`)).json()) as MessagePage;

/** env.DB, recording every statement it prepares. */
function recordingDb() {
  const sql: string[] = [];
  const db = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'prepare') return (s: string) => (sql.push(s), target.prepare(s));
      const v = Reflect.get(target, prop) as unknown;
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { db, sql };
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM messages WHERE our_addr = ?').bind(TO).run();
});

describe('refreshing a search without its count (countUnparsed: false)', () => {
  it('answers the same rows without the unparsed count; the first load still counts', async () => {
    await Promise.all([deliver('zebrafish report'), deliver('Order 1'), deliver('Order 2')]);
    const first = await list('q=zebrafish');
    expect(first.unparsed).toBe(2);
    const refresh = await list('q=zebrafish&countUnparsed=0');
    expect(refresh.items.map((m) => m.id)).toEqual(first.items.map((m) => m.id));
    expect('unparsed' in refresh).toBe(false);
    expect((await list('attachments=1&countUnparsed=0')).unparsed).toBeUndefined();
    // Explicitly asking for it is the same as the default.
    expect((await list('q=zebrafish&countUnparsed=1')).unparsed).toBe(2);
  });

  it('runs no COUNT over the scope', async () => {
    await deliver('Order 1');
    const counted = recordingDb();
    await listMessages(counted.db, { address: TO, q: 'zebrafish' });
    expect(counted.sql.filter((s) => s.includes('COUNT('))).toHaveLength(1);

    const refresh = recordingDb();
    await listMessages(refresh.db, { address: TO, q: 'zebrafish', countUnparsed: false });
    expect(refresh.sql).toHaveLength(1);
    expect(refresh.sql.filter((s) => s.includes('COUNT('))).toEqual([]);
  });
});
