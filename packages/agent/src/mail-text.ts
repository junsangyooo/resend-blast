/**
 * Readable text of a raw message for agents. The Worker stores only header facts (no body parsing on the
 * free plan), so agents parse the raw source themselves with postal-mime, like the screens do
 * (packages/ui/src/features/mail/parse.ts). No DOM here: HTML-only mail goes through the AI package's tag stripper.
 */
import PostalMime, { type Address } from 'postal-mime';
import { htmlToText } from '@email-blast/ai';

export interface MailText {
  text: string;
  /** The text was cut at `maxChars`. */
  truncated: boolean;
  /** Reply-To addresses, when the sender set them. */
  replyTo: string[];
  attachments: { filename: string | null; contentType: string; size: number }[];
}

function addresses(list: Address[] | undefined): string[] {
  return (list ?? []).flatMap((a) => (a.group ? a.group.map((m) => m.address) : a.address ? [a.address] : []));
}

function byteSize(content: ArrayBuffer | Uint8Array | string): number {
  return typeof content === 'string' ? new TextEncoder().encode(content).byteLength : content.byteLength;
}

/** Parse a raw RFC 5322 message into text for an agent. */
export async function mailText(source: ArrayBuffer | Uint8Array, maxChars = 20_000): Promise<MailText> {
  const email = await PostalMime.parse(source);
  const raw = email.text?.trim() ? email.text : email.html ? htmlToText(email.html) : '';
  const body = raw.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const truncated = body.length > maxChars;
  return {
    text: truncated ? body.slice(0, maxChars) : body,
    truncated,
    replyTo: addresses(email.replyTo),
    attachments: email.attachments
      .filter((a) => a.disposition !== 'inline' || !a.contentId)
      .map((a) => ({ filename: a.filename, contentType: a.mimeType || 'application/octet-stream', size: byteSize(a.content) })),
  };
}
