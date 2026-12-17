/**
 * Cheap plain text from a raw RFC 822 message, for AI prompts. Runs in the Worker on arrival, where the free
 * plan allows 10 ms CPU, so everything is bounded:
 *   - callers read at most MAIL_TEXT_MAX_BYTES of the raw source (an R2 range read; the rest is ignored),
 *   - multipart nesting is followed MAX_DEPTH levels deep,
 *   - an HTML-only body is cut to MAX_HTML_CHARS before tags are stripped,
 *   - the result is cut to `maxChars`.
 * It prefers text/plain and falls back to text/html. Attachments and headers other than the MIME ones are ignored.
 * Measured cost for a 64 KiB message is well under 1 ms (see test/mail-text.test.ts).
 */

export const MAIL_TEXT_MAX_BYTES = 64 * 1024;
const MAX_DEPTH = 4;
const MAX_HTML_CHARS = 32 * 1024;

interface Part {
  type: string;
  params: Record<string, string>;
  encoding: string;
  body: string;
}

/** Bytes → a string with one char per byte, so offsets stay byte offsets until a part is decoded. */
function binary(raw: Uint8Array): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 8192) out += String.fromCharCode(...raw.subarray(i, i + 8192));
  return out;
}

function splitHead(entity: string): { head: string; body: string } {
  const crlf = entity.indexOf('\r\n\r\n');
  const lf = entity.indexOf('\n\n');
  if (crlf >= 0 && (lf < 0 || crlf <= lf)) return { head: entity.slice(0, crlf), body: entity.slice(crlf + 4) };
  if (lf >= 0) return { head: entity.slice(0, lf), body: entity.slice(lf + 2) };
  return { head: entity, body: '' };
}

function parsePart(entity: string): Part {
  const { head, body } = splitHead(entity);
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  const [type = 'text/plain', ...rest] = (headers.get('content-type') ?? 'text/plain').split(';');
  const params: Record<string, string> = {};
  for (const p of rest) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).trim().toLowerCase()] = p.slice(eq + 1).trim().replace(/^"|"$/g, '');
  }
  return { type: type.trim().toLowerCase(), params, encoding: (headers.get('content-transfer-encoding') ?? '').toLowerCase(), body };
}

function children(part: Part): string[] {
  const boundary = part.params.boundary;
  if (!boundary) return [];
  const marker = `--${boundary}`;
  const out: string[] = [];
  let at = part.body.indexOf(marker);
  while (at >= 0) {
    const start = part.body.indexOf('\n', at);
    if (start < 0 || part.body.startsWith('--', at + marker.length)) break;
    const next = part.body.indexOf(marker, start);
    out.push(part.body.slice(start + 1, next < 0 ? undefined : next));
    at = next;
  }
  return out;
}

function find(entity: string, depth: number, found: { plain?: Part; html?: Part }): void {
  const part = parsePart(entity);
  if (part.type.startsWith('multipart/')) {
    if (depth >= MAX_DEPTH) return;
    for (const child of children(part)) {
      find(child, depth + 1, found);
      if (found.plain) return;
    }
    return;
  }
  if (part.type === 'text/plain' && !found.plain) found.plain = part;
  else if (part.type === 'text/html' && !found.html) found.html = part;
}

function decodeTransfer(part: Part): string {
  if (part.encoding === 'base64') {
    const clean = part.body.replace(/[^A-Za-z0-9+/=]/g, '');
    try {
      return atob(clean.slice(0, clean.length - (clean.length % 4)));
    } catch {
      return '';
    }
  }
  if (part.encoding === 'quoted-printable') {
    return part.body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }
  return part.body;
}

function decodeCharset(bin: string, charset: string | undefined): string {
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) & 0xff;
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

/** Tags out, block ends to line breaks, common entities decoded. Not a sanitizer: the result is only read by a model. */
export function htmlToText(html: string): string {
  return html
    .slice(0, MAX_HTML_CHARS)
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, name: string) => {
      const lower = name.toLowerCase();
      if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 32);
      if (lower.startsWith('#') && lower !== '#39') return String.fromCodePoint(Number(lower.slice(1)) || 32);
      return ENTITIES[lower] ?? m;
    });
}

function tidy(text: string, maxChars: number): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxChars);
}

/** Readable body text of a raw message (or of its first MAIL_TEXT_MAX_BYTES). Empty when there is no text part. */
export function extractMailText(raw: Uint8Array, maxChars = 4000): string {
  const found: { plain?: Part; html?: Part } = {};
  find(binary(raw.subarray(0, MAIL_TEXT_MAX_BYTES)), 0, found);
  const plain = found.plain ? tidy(decodeCharset(decodeTransfer(found.plain), found.plain.params.charset), maxChars) : '';
  if (plain) return plain;
  if (!found.html) return '';
  return tidy(htmlToText(decodeCharset(decodeTransfer(found.html), found.html.params.charset)), maxChars);
}
