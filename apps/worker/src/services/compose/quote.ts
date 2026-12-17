/**
 * The original's text a mail carries below its own: a reply's quote, or a forward's text under '전달된 메일'.
 * One rule for the send (services/compose.ts deliver) and for approvals, which show this text in full as part of
 * what goes out (and freeze it into the draft, so the approval's content hash covers it).
 */
import type { ApprovalQuoted } from '@email-blast/api';

/** The quoted text: what the client (or agent) gave, else the original's stored preview (marked when cut). */
export function quotedTextOf(quotedText: string | null, preview: string | null): string | null {
  if (quotedText !== null) return quotedText;
  if (preview === null) return null;
  return preview.length >= 280 ? `${preview}…` : preview;
}

/** What a draft adds below its text, or null: a reply with quote on, or a forward with quote on and some text. */
export function outgoingQuote(
  d: { quote: boolean; quotedText: string | null; replyToId: string | null; forwardOfId: string | null },
  originalPreview: string | null,
): ApprovalQuoted | null {
  if (!d.quote) return null;
  if (d.replyToId) return { kind: 'quote', text: quotedTextOf(d.quotedText, originalPreview) ?? '' };
  if (d.forwardOfId) {
    const text = quotedTextOf(d.quotedText, originalPreview);
    return text ? { kind: 'forward', text } : null;
  }
  return null;
}
