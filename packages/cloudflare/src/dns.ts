/**
 * DNS records of a zone (DNS Read to list, DNS Edit to create). The app only ever adds records: it never
 * changes or deletes one (packages/host/src/setup/resend-dns.ts). Names are full names, zone included.
 */
import type { Cloudflare } from './client.ts';

export interface DnsRecord {
  id: string;
  type: string;
  /** Full name, zone included (lower case). */
  name: string;
  content: string;
  /** MX only. */
  priority: number | null;
  proxied: boolean;
}

export interface DnsRecordInput {
  type: 'MX' | 'TXT' | 'CNAME';
  /** Full name, zone included. */
  name: string;
  content: string;
  /** MX only. */
  priority?: number;
  /** Shown next to the record in the dashboard; no effect on DNS answers. */
  comment?: string;
}

interface RawRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  priority?: number;
  proxied?: boolean;
}

const toRecord = (r: RawRecord): DnsRecord => ({
  id: r.id,
  type: r.type.toUpperCase(),
  name: r.name.toLowerCase().replace(/\.$/, ''),
  content: r.content,
  priority: typeof r.priority === 'number' ? r.priority : null,
  proxied: r.proxied === true,
});

const QUOTED = /^"(?:[^"\\]|\\.)*"(?:\s+"(?:[^"\\]|\\.)*")*$/;

const unquote = (c: string) => (c.match(/"((?:[^"\\]|\\.)*)"/g) ?? []).map((q) => q.slice(1, -1).replace(/\\(.)/g, '$1')).join('');

/**
 * TXT content as one string. Cloudflare keeps TXT content as quoted character strings (`"v=spf1 …"`, a long value
 * split into several: `"…" "…"`); some providers hand values out the same way. Unquoted text is returned as is.
 * A quote on one side only (an odd number of quotes: cut off, or stray) is read as if the other side had one, else
 * dropped: `"v=spf1 … ~all` and `v=spf1 … ~all"` are both `v=spf1 … ~all`. Quotes still left after this are part of
 * the value (a caller that writes TXT refuses such a value: resend-dns.ts).
 */
export function txtValue(content: string): string {
  const c = content.trim();
  if (QUOTED.test(c)) return unquote(c);
  // Balanced quotes in unquoted text (`x "y"`) are the value's own.
  if ((c.match(/(?<!\\)"/g) ?? []).length % 2 === 0) return c;
  const opens = c.startsWith('"');
  const closes = c.length > 1 && c.endsWith('"') && !c.endsWith('\\"');
  if (opens && !closes) return QUOTED.test(`${c}"`) ? unquote(`${c}"`) : c.slice(1).trim();
  if (closes && !opens) return QUOTED.test(`"${c}`) ? unquote(`"${c}`) : c.slice(0, -1).trim();
  // Quoted, with one quote too many at an end (`"…""`, `""…"`).
  if (opens && closes) {
    for (const t of [c.slice(0, -1), c.slice(1)]) if (QUOTED.test(t)) return unquote(t);
  }
  return c;
}

/**
 * TXT content the way Cloudflare's API documents it: quoted character strings (RFC 1035) of at most 255 bytes
 * each, a longer value split into several (developers.cloudflare.com/api, DNS records › create: `content`).
 */
export function txtContent(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  for (let at = 0; at < bytes.length || chunks.length === 0; ) {
    let end = Math.min(at + 255, bytes.length);
    // Never split inside a UTF-8 sequence (continuation bytes are 10xxxxxx).
    while (end < bytes.length && end > at && (bytes[end]! & 0xc0) === 0x80) end--;
    chunks.push(decoder.decode(bytes.slice(at, end)));
    at = end;
    if (at >= bytes.length) break;
  }
  return chunks.map((c) => `"${c.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`).join(' ');
}

/** Every record with this exact name (any type): Cloudflare's `name` filter is the exact full name. */
export async function listDnsRecordsNamed(cf: Cloudflare, zoneId: string, name: string): Promise<DnsRecord[]> {
  const rows = await cf.pages<RawRecord>(`/zones/${zoneId}/dns_records`, { name: name.toLowerCase(), per_page: 100 });
  return rows.map(toRecord).filter((r) => r.name === name.toLowerCase());
}

/** Add one record, DNS only (never proxied), automatic TTL. TXT `content` is the plain value: it is quoted here. */
export async function createDnsRecord(cf: Cloudflare, zoneId: string, input: DnsRecordInput): Promise<DnsRecord> {
  const body = {
    type: input.type,
    name: input.name,
    content: input.type === 'TXT' ? txtContent(input.content) : input.content,
    ttl: 1,
    proxied: false,
    ...(input.type === 'MX' ? { priority: input.priority ?? 10 } : {}),
    ...(input.comment ? { comment: input.comment } : {}),
  };
  return toRecord(await cf.send<RawRecord>('POST', `/zones/${zoneId}/dns_records`, body));
}
