import { describe, expect, it } from 'vitest';
import type { SendRecipient } from '@email-blast/api';
import { recipientBadge } from './SendDetail';
import { sendActions } from './status';

const r = (o: Partial<SendRecipient>): SendRecipient => ({
  email: 'a@example.com', name: null, status: 'sent', skipReason: null, error: null, sentAt: '2026-12-17T00:00:00Z',
  deliveredAt: null, delayedAt: null, openedAt: null, bouncedAt: null, complainedAt: null, repliedAt: null, ...o,
});

describe('recipient badge', () => {
  it('shows how far a sent mail got', () => {
    expect(recipientBadge(r({}))).toEqual({ key: 'history.recipient.sent', tone: 'accent' });
    expect(recipientBadge(r({ deliveredAt: 'x' }))).toEqual({ key: 'history.recipient.delivered', tone: 'success' });
    expect(recipientBadge(r({ deliveredAt: 'x', bouncedAt: 'y' }))).toEqual({ key: 'history.recipient.bounced', tone: 'error' });
    expect(recipientBadge(r({ deliveredAt: 'x', complainedAt: 'y' }))).toEqual({ key: 'history.recipient.complained', tone: 'error' });
    expect(recipientBadge(r({ status: 'skipped' }))).toEqual({ key: 'history.recipient.skipped', tone: 'warning' });
  });
  it('offers resume only while someone is left', () => {
    const counts = { total: 300, queued: 0, sent: 120, failed: 0, skipped: 180, delivered: 0, opened: 0, bounced: 0, complained: 0, replied: 0 };
    expect(sendActions({ status: 'stopped', counts }).resume).toBe(false);
    expect(sendActions({ status: 'stopped', counts: { ...counts, queued: 5 } }).resume).toBe(true);
  });
});
