import PostalMime, { type Address } from 'postal-mime';
import type { ParsedUpdate } from '@email-blast/api';
import { htmlToText } from '@email-blast/core/text-mail';

export interface ParsedAttachmentView {
  filename: string | null;
  mimeType: string;
  size: number;
  contentId: string | null;
  disposition: string | null;
  blob: Blob;
}

export interface ParsedMail {
  subject: string | null;
  fromName: string | null;
  /** Reply-To addresses (where a reply goes instead of the sender), group members included. */
  replyTo: string[];
  html: string | null;
  text: string | null;
  attachments: ParsedAttachmentView[];
}

function toBlob(content: ArrayBuffer | Uint8Array | string, type: string): Blob {
  if (typeof content === 'string') return new Blob([content], { type });
  const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
  return new Blob([bytes as BlobPart], { type });
}

/** Bare addresses of a header's list, members of a group listed too. */
export function addressesOf(list: Address[] | undefined): string[] {
  return (list ?? []).flatMap((a) => (a.group ? a.group.map((m) => m.address) : [a.address])).filter((a): a is string => !!a);
}

export async function parseRaw(raw: Blob): Promise<ParsedMail> {
  const email = await PostalMime.parse(await raw.arrayBuffer());
  return {
    subject: email.subject ?? null,
    fromName: email.from && 'name' in email.from ? email.from.name || null : null,
    replyTo: addressesOf(email.replyTo),
    html: email.html ?? null,
    text: email.text ?? null,
    attachments: (email.attachments ?? []).map((a) => {
      const blob = toBlob(a.content as ArrayBuffer | Uint8Array | string, a.mimeType || 'application/octet-stream');
      return {
        filename: a.filename ?? null,
        mimeType: a.mimeType || 'application/octet-stream',
        size: blob.size,
        contentId: a.contentId ? a.contentId.replace(/^<|>$/g, '') : null,
        disposition: a.disposition ?? null,
        blob,
      };
    }),
  };
}

/** Attachments the reader lists: everything except inline images referenced by cid. */
export function listedAttachments(m: ParsedMail): ParsedAttachmentView[] {
  const html = m.html ?? '';
  return m.attachments.filter((a) => !(a.contentId && a.disposition !== 'attachment' && html.includes(`cid:${a.contentId}`)));
}

export function previewText(m: ParsedMail): string {
  const fromText = m.text?.trim();
  if (fromText) return fromText;
  if (!m.html) return '';
  const doc = new DOMParser().parseFromString(m.html, 'text/html');
  doc.querySelectorAll('style,script,head').forEach((n) => n.remove());
  // Block boundaries become spaces so "…됩니다.</p><p>지금" does not run together.
  doc.querySelectorAll('br,p,div,li,tr,td,th,h1,h2,h3,h4,h5,h6,blockquote,section,article,table').forEach((n) => {
    n.insertAdjacentText(n.nodeName === 'BR' ? 'afterend' : 'beforeend', ' ');
  });
  return (doc.body?.textContent ?? '').trim();
}

export function toParsedUpdate(m: ParsedMail, needsHeaderFix: boolean): ParsedUpdate {
  const listed = listedAttachments(m);
  return {
    preview: previewText(m).replace(/\s+/g, ' ').slice(0, 280),
    hasAttachments: listed.length > 0,
    attachments: listed.map((a) => ({ filename: a.filename, contentType: a.mimeType, size: a.size })),
    ...(needsHeaderFix ? { subject: m.subject ?? undefined, fromName: m.fromName } : {}),
  };
}

const REMOTE = /(src|background)\s*=\s*["']?\s*https?:|url\(\s*["']?\s*https?:/i;

export function hasRemoteImages(html: string | null): boolean {
  return !!html && REMOTE.test(html);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export interface FrameOptions {
  /** Load http(s) images, styles and fonts (after "Show images", or for our own templates). */
  allowRemote: boolean;
  /** cid: references → blob: URLs of the parsed inline parts. */
  cidUrls?: Map<string, string>;
  /** Extra CSS for the screen's own use (editor outlines); never content from the mail. */
  extraCss?: string;
}

/**
 * Build the iframe document for any mail HTML (received mail, templates, previews). Scripts never run
 * (sandbox without allow-scripts + CSP), remote resources load only with `allowRemote`, and cid: images come
 * from the parsed parts. Plain text renders as preformatted text with clickable links.
 */
export function frameDocument(body: { html: string | null; text: string | null }, opts: FrameOptions): string {
  const img = ['data:', 'blob:', ...(opts.allowRemote ? ['https:', 'http:'] : [])].join(' ');
  const csp = `default-src 'none'; img-src ${img}; style-src 'unsafe-inline'${opts.allowRemote ? ' https: http:' : ''}; font-src data:${opts.allowRemote ? ' https: http:' : ''}; media-src 'none'; frame-src 'none'; form-action 'none'`;
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">
<style>
  html,body{margin:0;padding:0;background:#fff;color:#161a22;font:14px/22px 'IBM Plex Sans KR','Roboto',system-ui,sans-serif;word-break:keep-all;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  pre.eb-text{white-space:pre-wrap;font:inherit;margin:0}
  a{color:#4747d6}
${opts.extraCss ?? ''}
</style>`;
  let content: string;
  if (body.html) {
    const cid = opts.cidUrls;
    content = cid ? body.html.replace(/cid:([^"'\s)>]+)/gi, (whole, id: string) => cid.get(id) ?? whole) : body.html;
  } else {
    const linked = escapeHtml(body.text ?? '').replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
    content = `<pre class="eb-text">${linked}</pre>`;
  }
  return `<!doctype html><html><head>${head}</head><body>${content}</body></html>`;
}

/** The reader's document for a parsed message. */
export function buildFrameDoc(m: ParsedMail, opts: { allowRemote: boolean; cidUrls: Map<string, string> }): string {
  return frameDocument(m, opts);
}

/** The original's plain text for a reply quote or forward: the text part, else the HTML part as text. */
export function quotedText(m: ParsedMail): string {
  const text = m.text?.replace(/\r\n?/g, '\n').trim();
  if (text) return text;
  return m.html ? htmlToText(m.html) : '';
}
