/**
 * What a bulk send sends. Content is fixed when the send is made (start or schedule): the template's subject,
 * HTML and text as the send's purpose shapes them (core unsub-footer `withPurpose`: the "(광고) " subject prefix for
 * ad mail, and the purpose's unsubscribe line when the body has no %%UNSUB_URL%%, in the workspace language; ad
 * mail also names its sender from the brand settings). The template test send uses the same helper and options, so a
 * test is what the send carries.
 * Each recipient then gets a personalized copy with their own signed unsubscribe link, in the body and in
 * List-Unsubscribe + List-Unsubscribe-Post (RFC 8058 one-click). Building is deterministic per (send, recipient,
 * claim): a retried Resend batch is byte-identical, so its idempotency key dedupes it.
 */
import { fillPlaceholders, fillSubject, fillText, type PersonalizeVars } from '@email-blast/core/personalize';
import type { MailPurpose } from '@email-blast/api';
import { footerOptions, withPurpose, type FooterOptions } from '@email-blast/core/unsub-footer';
import { unsubscribeMailto, unsubscribeUrl } from '@email-blast/core/unsubscribe';
import { parseJson } from '../../lib/http';
import type { OutgoingMail } from '../mailer';

export interface SendContent {
  subject: string;
  html: string;
  text: string;
}

/** Footer language (the workspace's) and the ad sender line: one helper with the screens' previews. */
export { footerOptions };

/** The content stored on the send (and sent by a template test): subject prefix and footer of the purpose. */
export function sendContent(t: SendContent, purpose: MailPurpose, footer: FooterOptions = {}): SendContent {
  return withPurpose({ subject: t.subject, html: t.html, text: t.text }, purpose, footer);
}

/** The sends columns the queue and the mail builder read. */
export interface SendRow {
  id: string;
  name: string;
  template_id: string | null;
  subject: string;
  html: string;
  text: string;
  from_addr: string;
  from_name: string | null;
  reply_to: string | null;
  mode: 'resend' | 'cloudflare';
  purpose: MailPurpose;
  status: string;
  scheduled_at: string | null;
  started_at: string | null;
  base_url: string;
  created_at: string;
  /** 1: skip people who already got the template (checked again when a schedule starts). */
  skip_prior: number;
}

/** One claimed send_recipients row. */
export interface QueuedRecipient {
  rid: number;
  email: string;
  name: string | null;
  fields: string;
  attempts: number;
  attempt_at: string;
}

/** Subject lines never carry a line break (a name with CR/LF must not become a header). */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

function vars(r: { email: string; name: string | null; fields: string }, unsubscribeUrl: string): PersonalizeVars {
  const fields = parseJson<Record<string, unknown>>(r.fields, {});
  const field = (k: string) => (typeof fields[k] === 'string' ? (fields[k] as string) : undefined);
  return { name: r.name ?? '', email: r.email, company: field('company'), title: field('title'), unsubscribeUrl };
}

/** The mail for one recipient of a send. */
export async function bulkMail(send: SendRow, r: QueuedRecipient, opts: { secret: string; contactEmail: string }): Promise<OutgoingMail> {
  const unsub = await unsubscribeUrl(r.email, send.id, { secret: opts.secret, appBaseUrl: send.base_url, issuedAt: new Date(send.created_at) });
  const v = vars(r, unsub);
  const mailto = unsubscribeMailto(opts.contactEmail);
  return {
    from: { address: send.from_addr, name: send.from_name },
    to: [r.email],
    replyTo: send.reply_to,
    subject: oneLine(fillSubject(send.subject, v)),
    html: fillPlaceholders(send.html, v),
    text: fillText(send.text, v),
    headers: {
      'List-Unsubscribe': `<${unsub}>${mailto ? `, <${mailto}>` : ''}`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    tags: { send: send.id },
    // Same row + same claim → same key; a fresh claim after a definite refusal gets a new one.
    idempotencyKey: `bulk-${send.id}-${r.rid}-${Date.parse(r.attempt_at)}`,
  };
}

/** A template test: one personalized copy to `to`, the unsubscribe link inert. Not tracked, not suppressed. */
export function testMail(
  content: SendContent,
  purpose: MailPurpose,
  to: string,
  from: { address: string; name: string | null },
  footer: FooterOptions = {},
): OutgoingMail {
  const v = vars({ email: to, name: null, fields: '{}' }, '#');
  const withFooter = sendContent(content, purpose, footer);
  return {
    from,
    to: [to],
    subject: oneLine(fillSubject(withFooter.subject, v)),
    html: fillPlaceholders(withFooter.html, v),
    text: fillText(withFooter.text, v),
  };
}
