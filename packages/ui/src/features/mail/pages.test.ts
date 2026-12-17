import { describe, expect, it, vi } from 'vitest';
import type { MessageSummary } from '@email-blast/api';

const { getRaw, saveParsed } = vi.hoisted(() => ({ getRaw: vi.fn(), saveParsed: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: { getRaw, saveParsed } }));
vi.mock('./parse', () => ({ parseRaw: async () => ({}), toParsedUpdate: () => ({ preview: 'p', hasAttachments: false, attachments: [] }) }));

import { joinPages, slidOff } from './pages';
import { backfillPreviews, needsParse } from './backfill';

const msg = (id: string, date: string, extra: Partial<MessageSummary> = {}): MessageSummary => ({
  id,
  threadId: id,
  direction: 'in',
  folder: 'inbox',
  from: { address: 'a@example.net', name: null },
  ourAddress: 'help@example.com',
  ourDomain: 'example.com',
  ourLocalPart: 'help',
  counterparty: 'a@example.net',
  subject: 's',
  preview: 'p',
  date,
  hasAttachments: false,
  read: false,
  replied: false,
  auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  bulk: false,
  sendId: null,
  labelIds: [],
  hasAiDraft: false,
  ...extra,
});

describe('page 1 polled while "more" pages are shown', () => {
  const [d5, d4, d3, d2, d1] = ['5', '4', '3', '2', '1'].map((n) => msg(`m${n}`, `2026-12-1${n}T00:00:00Z`));

  it('keeps the rows new mail pushed off page 1, drops rows moved away from inside it', () => {
    const fresh = msg('m6', '2026-12-16T00:00:00Z');
    // Page size 3: [5,4,3] → new mail 6 arrives while 4 is archived elsewhere → [6,5,3]: nothing slid, 4 is gone.
    expect(slidOff([d5, d4, d3], [fresh, d5, d3])).toEqual([]);
    // [5,4,3] → two new mails: [7,6,5]; 4 and 3 now sit below page 1.
    const fresh7 = msg('m7', '2026-12-17T00:00:00Z');
    expect(slidOff([d5, d4, d3], [fresh7, fresh, d5])).toEqual([d4, d3]);
    expect(slidOff([d5, d4], [])).toEqual([]);
  });

  it('joins page 1 and the later rows once each', () => {
    expect(joinPages([d5, d4, d3], [d3, d2, d1]).map((m) => m.id)).toEqual(['m5', 'm4', 'm3', 'm2', 'm1']);
  });
});

describe('preview backfill', () => {
  it('parses a message once per session, even when its subject still reads undecoded afterwards', async () => {
    const odd = msg('odd', '2026-12-17T00:00:00Z', { subject: 'Re: =?x y?B?QQ==?= hi', preview: null });
    getRaw.mockResolvedValue(new Blob(['raw']));
    saveParsed.mockResolvedValue({ ...odd, preview: 'p' });
    expect(needsParse(odd)).toBe(true);
    await backfillPreviews([odd], () => undefined);
    await backfillPreviews([{ ...odd, preview: 'p' }], () => undefined);
    expect(getRaw).toHaveBeenCalledTimes(1);
    expect(needsParse({ ...odd, preview: 'p' })).toBe(false);
  });
});
