/**
 * One-to-one mail pieces shared by the Worker (sending and its own Sent copy) and screens (the composer):
 * reply/forward subjects and recipients, minimal HTML from typed text, signature and quote blocks, and a
 * plain MIME builder for the raw .eml the Worker keeps. Runtime-neutral (Workers, browsers, Node 22+).
 */
import { bytesToBase64 } from "./base64";

export interface MimeAddress {
  address: string;
  name?: string | null;
}

export type MailLang = "ko" | "en";

// ── Subjects and recipients ─────────────────────────────────────────────────────

/** `Re: <subject>` unless the subject already starts with a reply prefix. */
export function replySubject(subject: string): string {
  const s = subject.trim();
  return /^re\s*:/i.test(s) ? s : `Re: ${s}`.trim();
}

/** `Fwd: <subject>` unless the subject already starts with a forward prefix. */
export function forwardSubject(subject: string): string {
  const s = subject.trim();
  return /^(fwd?|fw)\s*:/i.test(s) ? s : `Fwd: ${s}`.trim();
}

/**
 * Who a reply goes to.
 * - Reply: the original's Reply-To when it has one, else its sender. When we sent the original (`direction`
 *   'out'), its recipients instead.
 * - Reply all: also everyone else on To and Cc.
 * Whether we sent it comes from the message's `direction`; without it (older callers) a sender on one of our
 * domains counts as us. Mail received from another of our own domains is answered to that sender: only the
 * address we answer from (`ourAddress`) is left out of the reply target. Our other addresses are left out of the
 * extra Reply-all recipients. Duplicates are dropped; addresses are lower-cased.
 */
export function replyRecipients(
  original: { from: string; replyTo?: string[]; to: string[]; cc: string[]; direction?: "in" | "out"; ourAddress?: string },
  isOurs: (address: string) => boolean,
  all: boolean,
): { to: string[]; cc: string[] } {
  const self = original.ourAddress?.trim().toLowerCase() ?? null;
  const seen = new Set<string>(self ? [self] : []);
  const take = (list: string[], skipOurs: boolean) => {
    const out: string[] = [];
    for (const raw of list) {
      const a = raw.trim().toLowerCase();
      if (!a || (skipOurs && isOurs(a)) || seen.has(a)) continue;
      seen.add(a);
      out.push(a);
    }
    return out;
  };
  const sentByUs = original.direction ? original.direction === "out" : isOurs(original.from.trim().toLowerCase());
  const replyTo = (original.replyTo ?? []).filter((a) => a.trim());
  const to = sentByUs ? take(original.to, true) : take(replyTo.length ? replyTo : [original.from], original.direction === undefined);
  if (!all) return { to, cc: [] };
  return { to: [...to, ...take(original.to, true)], cc: take(original.cc, true) };
}

// ── HTML from typed text ────────────────────────────────────────────────────────

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const URL_RE = /\bhttps?:\/\/[^\s<>"]+/gi;

/** Trailing punctuation is part of the sentence, not the link (a closing paren only when unbalanced). */
function trimUrl(url: string): string {
  let u = url.replace(/[.,;:!?'"]+$/, "");
  while (u.endsWith(")") && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
  return u;
}

/** Plain text as typed → minimal HTML: escaped, bare http(s) links clickable, line breaks kept. */
export function textToHtml(text: string): string {
  const src = text.replace(/\r\n?/g, "\n");
  let out = "";
  let last = 0;
  for (const m of src.matchAll(URL_RE)) {
    const url = trimUrl(m[0]);
    const start = m.index ?? 0;
    out += escapeHtml(src.slice(last, start));
    out += `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;
    last = start + url.length;
  }
  out += escapeHtml(src.slice(last));
  return out.replace(/\n/g, "<br>\n");
}

// ── Signature, quote and forward blocks ─────────────────────────────────────────

export interface MailBlock {
  text: string;
  html: string;
}

/** A saved signature: `-- ` delimiter in text (RFC 3676), optional logo above the text in HTML. */
export function signatureBlock(sig: { text: string; logoUrl: string | null }): MailBlock {
  const logo = sig.logoUrl
    ? `<img src="${escapeHtml(sig.logoUrl)}" alt="" style="display:block;max-height:64px;max-width:240px;margin:0 0 8px">`
    : "";
  return {
    text: `-- \n${sig.text.replace(/\r\n?/g, "\n")}`,
    html: `<div data-eb="signature">${logo}${textToHtml(sig.text)}</div>`,
  };
}

const WORDS: Record<MailLang, { wrote: (date: string, who: string) => string; fwd: string; from: string; date: string; subject: string; to: string; cc: string }> = {
  en: {
    wrote: (date, who) => `On ${date}, ${who} wrote:`,
    fwd: "---------- Forwarded message ---------",
    from: "From",
    date: "Date",
    subject: "Subject",
    to: "To",
    cc: "Cc",
  },
  ko: {
    wrote: (date, who) => `${date}, ${who}님이 작성:`,
    fwd: "---------- 전달된 메일 ----------",
    from: "보낸 사람",
    date: "날짜",
    subject: "제목",
    to: "받는 사람",
    cc: "참조",
  },
};

/** Date for attribution lines in the workspace's language and zone (UTC when the zone is unknown). */
export function formatMailDate(iso: string, lang: MailLang, timeZone: string): string {
  const d = new Date(iso);
  const opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  const locale = lang === "ko" ? "ko-KR" : "en-US";
  try {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone }).format(d);
  } catch {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone: "UTC" }).format(d);
  }
}

function who(m: MimeAddress): string {
  return m.name ? `${m.name} <${m.address}>` : m.address;
}

/** The original below a reply: attribution line, then `> `-prefixed text / a blockquote. */
export function quoteBlock(o: { lang: MailLang; timeZone: string; date: string; from: MimeAddress; text: string }): MailBlock {
  const line = WORDS[o.lang].wrote(formatMailDate(o.date, o.lang, o.timeZone), who(o.from));
  const body = o.text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return {
    text: `${line}\n${body.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n")}`,
    html:
      `<div data-eb="quote"><div>${escapeHtml(line)}</div>` +
      `<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${textToHtml(body)}</blockquote></div>`,
  };
}

/** The header summary of a forwarded message, with its text below when given. */
export function forwardBlock(o: {
  lang: MailLang;
  timeZone: string;
  date: string;
  from: MimeAddress;
  subject: string;
  to: string[];
  cc: string[];
  text: string | null;
}): MailBlock {
  const w = WORDS[o.lang];
  const rows: [string, string][] = [
    [w.from, who(o.from)],
    [w.date, formatMailDate(o.date, o.lang, o.timeZone)],
    [w.subject, o.subject],
    [w.to, o.to.join(", ")],
  ];
  if (o.cc.length) rows.push([w.cc, o.cc.join(", ")]);
  const head = [w.fwd, ...rows.map(([k, v]) => `${k}: ${v}`)].join("\n");
  const body = o.text ? o.text.replace(/\r\n?/g, "\n") : "";
  return {
    text: body ? `${head}\n\n${body}` : head,
    html:
      `<div data-eb="forward"><div>${escapeHtml(w.fwd)}<br>\n${rows.map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(v)}`).join("<br>\n")}</div>` +
      (body ? `<br>\n<div>${textToHtml(body)}</div>` : "") +
      `</div>`,
  };
}

/**
 * The full bodies of a typed mail: the person's text (or ready HTML), then the signature, then the quote.
 * Ready HTML keeps its own document: the blocks go before its `</body>` (or after it when there is none).
 */
export function composeBodies(o: { text: string; html: string | null; blocks: MailBlock[] }): MailBlock {
  const text = [o.text.replace(/\r\n?/g, "\n").replace(/\s+$/, ""), ...o.blocks.map((b) => b.text)].filter(Boolean).join("\n\n");
  const extra = o.blocks.map((b) => `<br>\n${b.html}`).join("\n");
  if (o.html !== null) {
    const at = o.html.toLowerCase().lastIndexOf("</body>");
    const html = at >= 0 ? `${o.html.slice(0, at)}${extra}\n${o.html.slice(at)}` : `${o.html}\n${extra}`;
    return { text, html };
  }
  return {
    text,
    html: `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>\n<div>${textToHtml(o.text)}</div>\n${extra}\n</body></html>`,
  };
}

// ── MIME ────────────────────────────────────────────────────────────────────────

const utf8 = new TextEncoder();
const PRINTABLE = /^[\x20-\x7e]*$/;

/** RFC 2047 encoded-words (UTF-8, B) for non-ASCII header text, each word ≤ 75 chars. ASCII stays as is. */
export function encodeHeaderText(s: string): string {
  if (PRINTABLE.test(s)) return s;
  // 45 bytes → 60 base64 chars + 12 for `=?UTF-8?B?…?=` stays within 75. Characters are never split.
  const words: number[][] = [];
  let chunk: number[] = [];
  for (const ch of s) {
    const bytes = utf8.encode(ch);
    if (chunk.length + bytes.length > 45) {
      words.push(chunk);
      chunk = [];
    }
    chunk.push(...bytes);
  }
  if (chunk.length) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${bytesToBase64(Uint8Array.from(w))}?=`).join("\r\n ");
}

/** `Name <a@b>` for a header: quoted when it has specials, encoded-words when it is not ASCII. */
export function formatAddress(m: MimeAddress): string {
  const name = (m.name ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!name) return m.address;
  if (!PRINTABLE.test(name)) return `${encodeHeaderText(name)} <${m.address}>`;
  if (/^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ ]+$/.test(name)) return `${name} <${m.address}>`;
  return `"${name.replace(/(["\\])/g, "\\$1")}" <${m.address}>`;
}

export interface MimeAttachment {
  filename: string;
  contentType: string;
  /** Base64. */
  content: string;
}

export interface MimeMessage {
  from: MimeAddress;
  to: string[];
  cc?: string[];
  /** Written only in our own copy (the Sent folder shows whom the person blind-copied). */
  bcc?: string[];
  subject: string;
  date: Date;
  messageId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  text: string;
  html: string;
  attachments?: MimeAttachment[];
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");
const wrap76 = (b64: string) => b64.replace(/.{76}/g, "$&\r\n").replace(/\r\n$/, "");
const crlf = (s: string) => s.replace(/\r\n?|\n/g, "\r\n");

function boundary(): string {
  const r = crypto.getRandomValues(new Uint8Array(12));
  return `=_eb_${Array.from(r, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** RFC 5322 date in UTC (`Wed, 17 Dec 2026 04:13:00 +0000`). */
export function rfc5322Date(d: Date): string {
  return d.toUTCString().replace(/GMT$/, "+0000");
}

function addressHeader(name: string, list: string[]): string | null {
  if (!list.length) return null;
  return `${name}: ${list.map(oneLine).join(",\r\n ")}`;
}

function fileParams(filename: string): { type: string; disposition: string } {
  const f = oneLine(filename);
  if (PRINTABLE.test(f)) {
    const q = `"${f.replace(/(["\\])/g, "\\$1")}"`;
    return { type: `name=${q}`, disposition: `filename=${q}` };
  }
  const pct = Array.from(utf8.encode(f), (b) =>
    /[A-Za-z0-9!#$&+.^_`|~-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, "0")}`,
  ).join("");
  return { type: `name="${encodeHeaderText(f)}"`, disposition: `filename*=UTF-8''${pct}` };
}

function textPart(type: "plain" | "html", body: string): string {
  return [
    `Content-Type: text/${type}; charset=UTF-8`,
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(bytesToBase64(utf8.encode(crlf(body)))),
  ].join("\r\n");
}

/**
 * The Message-ID header line (with its CRLF) to put in front of a message built without one: header order does not
 * matter, so a copy built before the send (the costly part: wrapping and encoding the files) only gains this line after.
 */
export function messageIdLine(messageId: string): string {
  return `Message-ID: ${oneLine(messageId)}\r\n`;
}

/** A complete RFC 5322 message (CRLF line ends): multipart/alternative text + HTML, multipart/mixed with files. */
export function buildMime(m: MimeMessage): string {
  const head = [
    `From: ${formatAddress(m.from)}`,
    addressHeader("To", m.to),
    addressHeader("Cc", m.cc ?? []),
    addressHeader("Bcc", m.bcc ?? []),
    `Subject: ${encodeHeaderText(oneLine(m.subject))}`,
    `Date: ${rfc5322Date(m.date)}`,
    m.messageId ? `Message-ID: ${oneLine(m.messageId)}` : null,
    m.inReplyTo ? `In-Reply-To: ${oneLine(m.inReplyTo)}` : null,
    m.references?.length ? `References: ${m.references.map(oneLine).join("\r\n ")}` : null,
    "MIME-Version: 1.0",
  ].filter((h): h is string => h !== null);

  const alt = boundary();
  const alternative = [`--${alt}`, textPart("plain", m.text), `--${alt}`, textPart("html", m.html), `--${alt}--`].join("\r\n");
  const files = m.attachments ?? [];
  if (!files.length) {
    return [...head, `Content-Type: multipart/alternative; boundary="${alt}"`, "", alternative, ""].join("\r\n");
  }
  const mixed = boundary();
  const parts = files.map((f) => {
    const p = fileParams(f.filename);
    return [
      `--${mixed}`,
      `Content-Type: ${oneLine(f.contentType)};\r\n ${p.type}`,
      `Content-Disposition: attachment;\r\n ${p.disposition}`,
      "Content-Transfer-Encoding: base64",
      "",
      wrap76(f.content),
    ].join("\r\n");
  });
  return [
    ...head,
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    "",
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
    alternative,
    ...parts,
    `--${mixed}--`,
    "",
  ].join("\r\n");
}
