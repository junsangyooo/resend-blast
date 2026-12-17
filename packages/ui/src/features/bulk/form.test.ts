import { describe, expect, it } from 'vitest';
import type { SendPreview, SenderOption, Settings } from '@email-blast/api';
import {
  bulkBlockedByPlan, bulkPlanLock, canPreview, cloudflareCapUnset, excludedEmails, initialForm, previewKey, shortZone, shownWarnings, toSendInput, validateForm, zoneDiffers, type BulkForm,
} from './form';

const senders: SenderOption[] = [
  { address: 'hello@example.com', name: 'Studio Example', domain: 'example.com', canSend: true },
  { address: 'news@example.net', name: null, domain: 'example.net', canSend: false },
];
const NOW = Date.parse('2026-12-17T00:00:00Z');

const ready: BulkForm = {
  templateId: 't1',
  purpose: 'notice',
  name: '',
  listIds: ['l1'],
  excludeListIds: [],
  excludeText: '',
  skipPrior: true,
  from: 'hello@example.com',
  fromName: 'Studio Example',
  replyTo: '',
  transactional: true,
  when: 'now',
  date: '2026-12-18',
  time: '09:00',
  timezone: 'Asia/Seoul',
};
const check = (f: Partial<BulkForm>, mode: 'resend' | 'cloudflare' = 'cloudflare') => validateForm({ ...ready, ...f }, { mode, senders, now: NOW });

describe('bulk send steps', () => {
  it('a complete form has no problems', () => {
    expect(check({})).toEqual({ problems: {}, first: null, at: null });
  });

  it('points at the first section to fix, in screen order', () => {
    const c = check({ templateId: '', listIds: [], from: '' });
    expect(c.first).toBe('email');
    expect(c.problems).toEqual({ email: ['template'], recipients: ['lists'], sender: ['from'] });
    expect(canPreview(c)).toBe(false);
  });

  it('checks the sender, the reply-to and the exclusions', () => {
    expect(check({ from: 'news@example.net' }).problems.sender).toEqual(['from_blocked']);
    expect(check({ replyTo: 'not an address' }).problems.sender).toEqual(['reply_to']);
    expect(check({ excludeText: 'kim@example.com\nno address here' }).problems.recipients).toEqual(['exclude_invalid']);
    expect(excludedEmails('김하나 <Kim@Example.com>, lee@example.net')).toEqual({ emails: ['kim@example.com', 'lee@example.net'], invalid: 0 });
  });

  it('needs the transactional tick in Cloudflare mode only; a preview can run before it', () => {
    const c = check({ transactional: false });
    expect(c).toMatchObject({ first: 'check', problems: { check: ['transactional'] } });
    expect(canPreview(c)).toBe(true);
    expect(check({ transactional: false }, 'resend').first).toBeNull();
  });

  it('turns a schedule in the chosen zone into an instant, 1 minute to 90 days ahead', () => {
    expect(check({ when: 'later', date: '2026-12-18', time: '09:00', timezone: 'Asia/Seoul' }).at).toBe('2026-12-18T00:00:00.000Z');
    expect(check({ when: 'later', date: '2026-12-17', time: '09:00', timezone: 'Asia/Seoul' }).problems.when).toEqual(['too_soon']);
    expect(check({ when: 'later', date: '2027-04-01', time: '09:00', timezone: 'Asia/Seoul' }).problems.when).toEqual(['too_far']);
    expect(check({ when: 'later', date: '2026-02-31', time: '09:00' }).problems.when).toEqual(['schedule_invalid']);
  });

  it('builds the request, and the transactional tick does not make the preview stale', () => {
    const input = toSendInput({ ...ready, excludeListIds: ['l1', 'l2'], replyTo: ' ', name: ' ' });
    expect(input).toMatchObject({ templateId: 't1', listIds: ['l1'], excludeListIds: ['l2'], replyTo: null, name: undefined, skipPriorRecipients: true });
    expect(previewKey({ ...ready, transactional: false })).toBe(previewKey(ready));
    expect(previewKey({ ...ready, skipPrior: false })).not.toBe(previewKey(ready));
  });

  it('needs a mail type; advertising only with Resend', () => {
    expect(check({ purpose: '' })).toMatchObject({ first: 'check', problems: { check: ['purpose'] } });
    expect(check({ purpose: '' }, 'resend').problems.check).toEqual(['purpose']);
    expect(check({ purpose: 'ad' }).problems.check).toEqual(['ad_needs_resend']);
    expect(check({ purpose: 'ad' }, 'resend').first).toBeNull();
    // The counts do not depend on the type: choosing it keeps the preview, and the request carries it.
    expect(previewKey({ ...ready, purpose: 'ad' })).toBe(previewKey({ ...ready, purpose: '' }));
    expect(toSendInput({ ...ready, purpose: 'ad' }).purpose).toBe('ad');
    expect(canPreview(check({ purpose: '' }))).toBe(true);
  });

  it('locks bulk sending on Workers Free (verified addresses only)', () => {
    const cf = (recipientMode: 'verified_only' | 'arbitrary' | null, mode = 'cloudflare') =>
      ({ sending: { mode, cloudflareLimit: recipientMode ? { recipientMode } : null } }) as unknown as Settings;
    expect(bulkBlockedByPlan(cf('verified_only'), null)).toBe(true);
    expect(bulkBlockedByPlan(cf('arbitrary'), null)).toBe(false);
    expect(bulkBlockedByPlan(cf(null), { warnings: ['cf_paid_required'] } as SendPreview)).toBe(true);
    expect(bulkBlockedByPlan(cf('verified_only', 'resend'), null)).toBe(false);
  });

  it('locks while the plan was never read: unknown is not taken as paid; Workers Free comes first', () => {
    const cf = (limit: { recipientMode: 'verified_only' | 'arbitrary' | null } | null, mode = 'cloudflare') =>
      ({ sending: { mode, cloudflareLimit: limit } }) as unknown as Settings;
    expect(bulkPlanLock(cf(null), null)).toBe('limits_unknown');
    expect(bulkPlanLock(cf({ recipientMode: null }), null)).toBe('limits_unknown');
    expect(bulkPlanLock(cf(null), { warnings: ['cf_paid_required'] } as SendPreview)).toBe('plan');
    expect(bulkPlanLock(cf({ recipientMode: 'verified_only' }), null)).toBe('plan');
    expect(bulkPlanLock(cf({ recipientMode: 'arbitrary' }), { warnings: [] } as unknown as SendPreview)).toBeNull();
    expect(bulkPlanLock(cf(null, 'resend'), null)).toBeNull();
  });

  it("asks for a cap only when neither my cap nor Cloudflare's daily limit is known (the Worker's 409 rule)", () => {
    const cf = (cap: number | null, daily: number | null, mode: Settings['sending']['mode'] = 'cloudflare') =>
      ({ sending: { mode, cloudflareCap: cap, cloudflareLimit: daily === null ? null : { daily } } }) as unknown as Settings;
    expect(cloudflareCapUnset(cf(null, null))).toBe(true);
    expect(cloudflareCapUnset(cf(null, 1000))).toBe(false);
    expect(cloudflareCapUnset(cf(200, null))).toBe(false);
    expect(cloudflareCapUnset(cf(null, null, 'resend'))).toBe(false);
  });

  it('names a zone only when it reads differently from this computer', () => {
    const at = new Date('2026-12-18T00:00:00Z');
    expect(shortZone('UTC', at)).toBe('UTC');
    expect(shortZone('Asia/Seoul', at)).toBe('UTC+9');
    expect(shortZone('Asia/Kolkata', at)).toBe('UTC+5:30');
    expect(zoneDiffers('UTC', at, 'Asia/Seoul')).toBe(true);
    expect(zoneDiffers('Asia/Seoul', at, 'Asia/Tokyo')).toBe(false);
  });

  it('drops the transactional warning once the box is ticked', () => {
    const preview = { warnings: ['transactional_required', 'over_cap'] } as SendPreview;
    expect(shownWarnings(preview, { ...ready, transactional: true })).toEqual(['over_cap']);
    expect(shownWarnings(preview, { ...ready, transactional: false })).toEqual(['transactional_required', 'over_cap']);
  });

  it('starts from the workspace defaults and a usable sender', () => {
    const settings = { sending: { defaultFrom: 'news@example.net', defaultFromName: null }, workspace: { timezone: 'Asia/Seoul' } } as unknown as Settings;
    const f = initialForm({ settings, senders, templates: [], lists: [] }, 'missing', null, new Date(NOW));
    expect(f).toMatchObject({ templateId: '', purpose: '', from: 'hello@example.com', fromName: 'Studio Example', skipPrior: true, date: '2026-12-18', timezone: 'Asia/Seoul' });
  });
});
