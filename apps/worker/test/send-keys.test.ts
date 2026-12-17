/** The periodic cron drops send idempotency keys after 7 days (SND-B1); younger keys stay claimed. */
import { env } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { runPeriodicJobs } from '../src/services/periodic';
import { fakeNet } from './notify-fakes';

afterEach(() => void env.DB.prepare('DELETE FROM send_keys').run());

describe('send key sweep', () => {
  it('the periodic run removes keys older than 7 days and keeps the rest', async () => {
    const net = fakeNet();
    const now = new Date('2026-12-17T03:00:00.000Z');
    const at = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    await env.DB.batch(
      [['app', 'old-key-0001', at(8)], ['agent:id-a', 'old-key-0002', at(7.01)], ['app', 'new-key-0003', at(6.9)], ['app', 'new-key-0004', at(0)]].map(([actor, key, created]) =>
        env.DB.prepare("INSERT INTO send_keys (actor, scope, key, state, claim, lease_until, created_at) VALUES (?, 'send', ?, 'sent', 'c', ?, ?)").bind(actor, key, created, created),
      ),
    );
    await runPeriodicJobs(env, now);
    const { results } = await env.DB.prepare('SELECT key FROM send_keys ORDER BY key').all<{ key: string }>();
    expect(results.map((r) => r.key)).toEqual(['new-key-0003', 'new-key-0004']);
    net.restore();
  });
});
