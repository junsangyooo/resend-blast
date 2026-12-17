import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { authFailed, type AuthVerdict } from '@email-blast/api';
import { AUTH_FAILED_SQL } from '../src/mail/queries';

const VERDICTS: AuthVerdict[] = ['pass', 'fail', 'softfail', 'neutral', 'none', 'unknown'];

describe('suspected spam rule', () => {
  it('the list filter (SQL) and the reader badge / AI skip (api authFailed) agree on every verdict combination', async () => {
    const combos = VERDICTS.flatMap((spf) => VERDICTS.flatMap((dkim) => VERDICTS.map((dmarc) => ({ spf, dkim, dmarc }))));
    const { results } = await env.DB.prepare(
      `SELECT m.spf, m.dkim, m.dmarc, ${AUTH_FAILED_SQL} AS failed FROM (
         SELECT json_extract(value, '$.spf') AS spf, json_extract(value, '$.dkim') AS dkim, json_extract(value, '$.dmarc') AS dmarc FROM json_each(?)
       ) m`,
    )
      .bind(JSON.stringify(combos))
      .all<{ spf: AuthVerdict; dkim: AuthVerdict; dmarc: AuthVerdict; failed: number }>();
    expect(results).toHaveLength(combos.length);
    for (const r of results) expect(r.failed === 1, `${r.spf}/${r.dkim}/${r.dmarc}`).toBe(authFailed(r));
    expect(results.filter((r) => r.failed === 1).length).toBeGreaterThan(0);
  });
});
