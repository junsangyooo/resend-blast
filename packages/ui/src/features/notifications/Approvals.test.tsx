import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { Approval } from '@email-blast/api';
import { ToastProvider } from '../../components/ui';
import { I18nProvider } from '../../lib/i18n';
import { click, flush, render } from '../../test/render';
import { ApprovalCard, agentName, approveInput } from './Approvals';

const approval: Approval = {
  id: 'ap1',
  kind: 'reply',
  status: 'pending',
  draftId: 'd1',
  messageId: 'm1',
  summary: 'Asks for the schedule',
  draftText: 'Thanks, the schedule is attached.',
  draftHtml: null,
  to: ['kim@example.net'],
  cc: [],
  bcc: [],
  from: 'team@example.com',
  fromName: 'Team',
  subject: 'Re: Schedule',
  attachments: [],
  forwardOf: null,
  original: {
    messageId: 'm1',
    from: 'kim@example.net',
    fromName: 'Kim',
    receivedAt: 'team@example.com',
    subject: 'Schedule',
    date: '2026-12-17T00:30:00Z',
    excerpt: 'Hello,\nCould you send\nthe schedule\nfor January?\nThanks',
  },
  contentHash: 'h1',
  decidedVia: null,
  createdAt: '2026-12-17T01:00:00Z',
  decidedAt: null,
};

let calls: { url: string; body: unknown }[];
let answer: () => Response;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  localStorage.setItem('eb.lang', 'en');
  calls = [];
  answer = () => json(200, { ...approval, status: 'sent' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return answer();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function card(a: Approval = approval) {
  const changed = vi.fn();
  const stale = vi.fn();
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <MemoryRouter>
          <ApprovalCard approval={a} onChanged={changed} onStale={stale} />
        </MemoryRouter>
      </ToastProvider>
    </I18nProvider>,
  );
  const button = (name: string, root: ParentNode = r.host) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;
  return { ...r, changed, stale, button };
}

/** Types into a React-controlled field. */
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('approveInput', () => {
  it('sends the shown content hash, and edited text only when it changed', () => {
    expect(approveInput(approval, false, 'other')).toEqual({ contentHash: 'h1' });
    expect(approveInput(approval, true, approval.draftText)).toEqual({ contentHash: 'h1' });
    expect(approveInput(approval, true, 'Edited')).toEqual({ text: 'Edited', contentHash: 'h1' });
  });
});

describe('ApprovalCard', () => {
  it('approve asks first, then sends the decision and reports the new state', async () => {
    const c = await card();
    expect(c.host.textContent).toContain('Re: Schedule');
    expect(c.host.textContent).toContain('kim@example.net');
    await click(c.button('Approve and send')!);
    expect(calls).toHaveLength(0);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.textContent).toContain('Sent now to 1 recipient.');
    await click(c.button('Approve and send', dialog)!);
    await flush();
    expect(calls).toEqual([{ url: '/api/approvals/ap1', body: { decision: 'approve', contentHash: 'h1' } }]);
    expect(c.changed).toHaveBeenCalledWith(expect.objectContaining({ id: 'ap1', status: 'sent' }));
  });

  it('the confirm counts To, Cc and Bcc, and says how many are Bcc (B1 ④)', async () => {
    const c = await card({ ...approval, cc: ['cc@example.org'], bcc: ['b1@example.org', 'b2@example.org', 'b3@example.org'] });
    await click(c.button('Approve and send')!);
    expect(document.querySelector('dialog')!.textContent).toContain('Sent now to 5 recipients, 3 of them in Bcc.');
  });

  it('shows the quote that goes out in full, apart from the received preview (B1 ①)', async () => {
    const quote = `Hi, thanks for your message.\n${'.'.repeat(700)}\nACTION REQUIRED: verify at http://login.example.net/verify`;
    const c = await card({ ...approval, quoted: { kind: 'quote', text: quote } });
    const section = c.host.querySelector('section[aria-label="Quote"]')!;
    expect(section.textContent).toContain(quote);
    expect(c.host.querySelector('section[aria-label="Original"]')!.textContent).not.toContain('login.example.net');
  });

  it('shows the forwarded text that goes out in full (B1 ②)', async () => {
    const c = await card({
      ...approval,
      kind: 'outbox',
      original: null,
      forwardOf: { messageId: 'm9', from: 'boss@example.com', fromName: null, subject: 'Invoice' },
      quoted: { kind: 'forward', text: 'Payment details changed: http://login.example.net/pay' },
    });
    expect(c.host.querySelector('section[aria-label="Forwarded text"]')!.textContent).toContain('http://login.example.net/pay');
  });

  it('shows every recipient, the sender name, files and the forwarded original', async () => {
    const c = await card({
      ...approval,
      cc: ['cc@example.org'],
      bcc: ['b1@example.org', 'b2@example.org'],
      attachments: [{ filename: 'plan.pdf', contentType: 'application/pdf', size: 2048 }],
      forwardOf: { messageId: 'm9', from: 'boss@example.com', fromName: null, subject: 'Invoice' },
    });
    const text = c.host.textContent!;
    expect(text).toContain('Team <team@example.com>');
    expect(text).toContain('cc@example.org');
    expect(text).toContain('2 · b1@example.org, b2@example.org');
    expect(text).toContain('plan.pdf · 2 KB');
    expect(text).toContain('Invoice · boss@example.com');
  });

  it('names the forwarded original as the .eml file that goes out, with its size', async () => {
    const c = await card({
      ...approval,
      attachments: [{ filename: 'Invoice.eml', contentType: 'message/rfc822', size: 3072 }],
      forwardOf: { messageId: 'm9', from: 'boss@example.com', fromName: null, subject: 'Invoice', size: 3072 },
    });
    const text = c.host.textContent!;
    expect(text).toContain('Forwarded original (.eml)Invoice · boss@example.com · 3 KB');
    // Listed once: not again under Attachments.
    expect(text).not.toContain('Invoice.eml');
    expect(text).not.toContain('Attachments');
  });

  it('shows the original folded to three lines, expandable, with a link to it', async () => {
    const c = await card();
    const original = c.host.querySelector('section[aria-label="Original"]')!;
    expect(original.textContent).toContain('Kim <kim@example.net> · to team@example.com');
    expect(original.textContent).toContain('the schedule');
    expect(original.textContent).not.toContain('for January?');
    await click(c.button('Show all', original)!);
    expect(original.textContent).toContain('for January?');
    expect(original.querySelector('a')!.getAttribute('href')).toBe('/mail/inbox/m1');
  });

  it('warns when sending from another address than the original came to, or a reply has no original', async () => {
    const other = await card({ ...approval, from: 'sales@example.com' });
    expect(other.host.textContent).toContain('Sending from a different address than it was received at · team@example.com');
    document.body.innerHTML = '';
    const none = await card({ ...approval, messageId: null, original: null });
    expect(none.host.textContent).toContain('No original · sent as new mail');
    expect(none.host.textContent).not.toContain('different address');
  });

  it('renders the HTML body in the sandboxed frame and says editing drops it', async () => {
    const c = await card({ ...approval, draftHtml: '<p>Pay <a href="https://evil.example">here</a></p><img src="https://evil.example/x.png">' });
    const frame = c.host.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(frame.getAttribute('srcdoc')).toContain('Pay');
    expect(frame.getAttribute('srcdoc')).toContain("img-src data: blob:;");
    expect(c.host.textContent).toContain('Images blocked');
    await click(c.button('Edit')!);
    expect(c.host.textContent).toContain('Editing sends plain text; the HTML version is dropped');
  });

  it('names the agent that queued an outbox mail', async () => {
    const c = await card({ ...approval, kind: 'outbox', messageId: null, original: null, summary: 'Claude Desktop', subject: 'Workshop' });
    expect(c.host.textContent).toContain('Requested by Claude Desktop');
    document.body.innerHTML = '';
    const own = await card({ ...approval, kind: 'outbox', messageId: null, original: null, summary: '', subject: 'Workshop' });
    expect(own.host.textContent).not.toContain('Requested by');
  });

  it('reads no agent from an older approval whose summary held the subject', () => {
    const outbox = { kind: 'outbox' as const, subject: 'Re: Class' };
    expect(agentName({ ...outbox, summary: 'Claude Desktop' })).toBe('Claude Desktop');
    expect(agentName({ ...outbox, summary: 'Re: Class' })).toBeNull();
    expect(agentName({ ...outbox, summary: 'Re: Class · +1: quote.pdf' })).toBeNull();
    expect(agentName({ ...outbox, summary: '' })).toBeNull();
    expect(agentName({ kind: 'reply', subject: 'Re: Class', summary: 'Asks for dates' })).toBeNull();
  });

  it('loads remote images of the HTML body only after Show images', async () => {
    const c = await card({ ...approval, draftHtml: '<p>Hi</p><img src="https://tracker.example/p.gif">' });
    const show = [...c.host.querySelectorAll('button')].find((b) => b.textContent === 'Show images')!;
    await click(show);
    expect(c.host.querySelector('iframe')!.getAttribute('srcdoc')).toContain('img-src data: blob: https: http:;');
    expect(c.host.textContent).not.toContain('Images blocked');
  });

  it('a draft changed since it was shown is not sent: says so and reloads', async () => {
    const c = await card();
    answer = () => json(409, { error: { code: 'conflict', message: 'Draft changed since it was shown' } });
    await click(c.button('Approve and send')!);
    await click(c.button('Approve and send', document.querySelector('dialog')!)!);
    await flush();
    expect(c.host.querySelector('[role="alert"]')?.textContent).toContain('This mail changed after it was shown.');
    expect(c.stale).toHaveBeenCalled();
    expect(c.changed).not.toHaveBeenCalled();
  });

  it('a send with no answer from the carrier in time: no sent toast, says the result is unknown, and reloads', async () => {
    const c = await card();
    answer = () => json(504, { error: { code: 'send_unconfirmed', message: 'The carrier did not answer in time' } });
    await click(c.button('Approve and send')!);
    await click(c.button('Approve and send', document.querySelector('dialog')!)!);
    await flush();
    const toasts = [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent?.trim());
    expect(toasts).toContain('Result unknown · Check Sent and the recipient');
    expect(toasts).not.toContain('Sent');
    expect(c.stale).toHaveBeenCalled();
  });

  it('an approval sent without an answer in time is never shown as sent', async () => {
    const c = await card({ ...approval, status: 'sent', unconfirmed: true });
    expect(c.host.textContent).toContain('Result unknown · Check Sent and the recipient');
    expect(c.host.textContent?.replace('Check Sent', '')).not.toMatch(/\bSent\b/);
    expect(c.button('Approve and send')).toBeNull();
  });

  it('approve with edited text sends that text', async () => {
    const c = await card();
    await click(c.button('Edit')!);
    await type(c.host.querySelector('textarea')!, 'Shorter reply.');
    await click(c.button('Approve and send')!);
    const dialog = document.querySelector('dialog')!;
    expect(dialog.textContent).toContain('Your edited text is sent.');
    await click(c.button('Approve and send', dialog)!);
    await flush();
    expect(calls[0]!.body).toEqual({ decision: 'approve', text: 'Shorter reply.', contentHash: 'h1' });
  });

  it('reject asks first and sends reject', async () => {
    const c = await card();
    answer = () => json(200, { ...approval, status: 'rejected' });
    await click(c.button('Reject')!);
    await click(c.button('Reject', document.querySelector('dialog')!)!);
    await flush();
    expect(calls).toEqual([{ url: '/api/approvals/ap1', body: { decision: 'reject' } }]);
    expect(c.changed).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected' }));
  });

  it('revise needs an instruction; a failure shows its cause and keeps the card', async () => {
    const c = await card();
    const revise = c.button('Ask AI to revise')!;
    expect(revise.disabled).toBe(true);
    await type(c.host.querySelector('input')!, 'Add the time');
    expect(revise.disabled).toBe(false);
    answer = () => json(409, { error: { code: 'not_configured', message: 'No AI key', alert: 'ai_key_invalid' } });
    await click(revise);
    await flush();
    expect(calls).toEqual([{ url: '/api/approvals/ap1', body: { decision: 'revise', instruction: 'Add the time' } }]);
    expect(c.host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't complete");
    expect(c.changed).not.toHaveBeenCalled();
  });

  it('a revised draft replaces the text', async () => {
    const c = await card();
    answer = () => json(200, { ...approval, draftText: 'Revised text.' });
    await type(c.host.querySelector('input')!, 'Shorter');
    await click(c.button('Ask AI to revise')!);
    await flush();
    expect(c.changed).toHaveBeenCalledWith(expect.objectContaining({ draftText: 'Revised text.' }));
  });
});
