import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CRON_PERIODIC, CRON_SENDS } from '@email-blast/core/crons';

describe('cron triggers', () => {
  it('wrangler.jsonc lists exactly the triggers the Worker dispatches on', () => {
    const list = /"crons"\s*:\s*(\[[^\]]*\])/.exec(env.TEST_WRANGLER_CONFIG)?.[1];
    expect(list).toBeDefined();
    expect((JSON.parse(list!) as string[]).sort()).toEqual([CRON_SENDS, CRON_PERIODIC].sort());
  });
});
