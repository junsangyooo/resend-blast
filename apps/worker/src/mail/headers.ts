import type { AuthResults, AuthVerdict, Mailbox } from '@email-blast/api';

const ENCODED_WORD = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g;

function wordBytes(enc: string, text: string): Uint8Array {
  if (enc.toUpperCase() === 'B') {
    const bin = atob(text);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }
  const s = text.replace(/_/g, ' ');
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      out.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out.push(s.charCodeAt(i));
    }
  }
  return Uint8Array.from(out);
}

/**
 * Decode RFC 2047 encoded-words (`=?UTF-8?B?...?=`). Adjacent words in one charset are joined as bytes before
 * decoding, so a character split across two words survives. Unknown charsets are left encoded for the client to fix.
 */
export function decodeMimeWords(input: string | null | undefined): string {
  if (!input) return '';
  // Whitespace between two adjacent encoded-words is not part of the text (RFC 2047 §6.2).
  const joined = input.replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?[^?]+\?[bBqQ]\?)/g, '$1');
  let out = '';
  let last = 0;
  /** A run of adjacent words in one charset: their bytes, and the source text kept when decoding fails. */
  let run: { charset: string; bytes: Uint8Array[]; source: string; end: number } | null = null;
  const flush = () => {
    if (!run) return;
    const all = new Uint8Array(run.bytes.reduce((n, b) => n + b.length, 0));
    let o = 0;
    for (const b of run.bytes) {
      all.set(b, o);
      o += b.length;
    }
    try {
      out += new TextDecoder(run.charset, { fatal: true, ignoreBOM: false }).decode(all);
    } catch {
      out += run.source;
    }
    run = null;
  };
  for (const m of joined.matchAll(ENCODED_WORD)) {
    const at = m.index ?? 0;
    const charset = m[1]!.split('*')[0]!.trim().toLowerCase();
    let bytes: Uint8Array | null;
    try {
      bytes = wordBytes(m[2]!, m[3]!);
    } catch {
      bytes = null;
    }
    if (run && (at !== run.end || run.charset !== charset || !bytes)) flush();
    if (!run) out += joined.slice(last, at);
    if (bytes && run) {
      run.bytes.push(bytes);
      run.source += m[0];
      run.end = at + m[0].length;
    } else if (bytes) {
      run = { charset, bytes: [bytes], source: m[0], end: at + m[0].length };
    } else {
      out += m[0];
    }
    last = at + m[0].length;
  }
  flush();
  return out + joined.slice(last);
}

/** Text a client should decode again: an encoded-word the Worker could not decode, or a replacement character. */
export function needsDecoding(s: string | null | undefined): boolean {
  return !!s && (/=\?[^?]+\?[bBqQ]\?[^?]*\?=/.test(s) || s.includes('�'));
}

/** The header block can be this long at most (bytes); anything past it is not read. */
const HEADER_BLOCK_MAX = 65_536;

/**
 * The message's header block as a binary string (one char per byte): the bytes before the first empty line,
 * at most 64 KiB. No body byte is read.
 */
export function headerBlock(raw: Uint8Array): string {
  const limit = Math.min(raw.length, HEADER_BLOCK_MAX);
  let end = limit;
  if (raw[0] === 0x0a || (raw[0] === 0x0d && raw[1] === 0x0a)) return '';
  for (let i = 0; i + 1 < limit; i++) {
    if (raw[i] === 0x0a && (raw[i + 1] === 0x0a || (raw[i + 1] === 0x0d && raw[i + 2] === 0x0a))) {
      end = i;
      break;
    }
  }
  let bin = '';
  for (let i = 0; i < end; i += 0x8000) bin += String.fromCharCode(...raw.subarray(i, Math.min(end, i + 0x8000)));
  return bin;
}

/**
 * The first (topmost) field of this name in a header block, unfolded (CRLF + WSP → WSP), as a binary string.
 * Null when the block has no such field.
 */
export function topHeaderField(block: string, name: string): string | null {
  const m = block.match(new RegExp(`(?:^|\\n)${name}[ \\t]*:[ \\t]*([^\\r\\n]*(?:\\r?\\n[ \\t][^\\r\\n]*)*)`, 'i'));
  return m ? m[1]!.replace(/\r?\n(?=[ \t])/g, '') : null;
}

/**
 * One header's value read from the message source, for header bytes sent raw (8-bit, no encoded-words): UTF-8 when
 * the bytes are UTF-8, else EUC-KR (common from Korean mailers). Null when the header is absent or neither decodes.
 * `raw` may be the source or its header block (headerBlock).
 */
export function rawHeaderValue(raw: Uint8Array | string, name: string): string | null {
  const field = topHeaderField(typeof raw === 'string' ? raw : headerBlock(raw), name);
  if (field === null) return null;
  const value = Uint8Array.from(field, (c) => c.charCodeAt(0));
  for (const charset of ['utf-8', 'euc-kr']) {
    try {
      return new TextDecoder(charset, { fatal: true, ignoreBOM: false }).decode(value).trim();
    } catch {
      // next charset
    }
  }
  return null;
}

/** Split an address list on commas that are outside quotes, comments and angle brackets. */
function splitAddressList(value: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  let angle = 0;
  let paren = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && quoted) {
      cur += ch + (value[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '<') angle++;
    else if (!quoted && ch === '>') angle = Math.max(0, angle - 1);
    else if (!quoted && ch === '(') paren++;
    else if (!quoted && ch === ')') paren = Math.max(0, paren - 1);
    if (ch === ',' && !quoted && angle === 0 && paren === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function parseMailbox(value: string | null | undefined): Mailbox | null {
  if (!value) return null;
  const v = value.trim();
  const angle = v.match(/^(.*)<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/s);
  if (angle) {
    let name = angle[1].trim().replace(/^"(.*)"$/s, '$1').replace(/\\(.)/g, '$1').trim();
    name = decodeMimeWords(name);
    return { address: angle[2].toLowerCase(), name: name || null };
  }
  const bare = v.replace(/\(.*?\)/g, '').trim();
  if (/^[^\s@]+@[^\s@]+$/.test(bare)) {
    const comment = v.match(/\((.*?)\)/);
    return { address: bare.toLowerCase(), name: comment ? decodeMimeWords(comment[1].trim()) || null : null };
  }
  return null;
}

export function parseAddressList(value: string | null | undefined): string[] {
  if (!value) return [];
  return splitAddressList(value)
    .map((p) => parseMailbox(p)?.address)
    .filter((a): a is string => Boolean(a));
}

/** Message-IDs from Message-ID / In-Reply-To / References, angle brackets kept (`<id@host>`). */
export function parseMessageIds(value: string | null | undefined): string[] {
  if (!value) return [];
  return [...value.matchAll(/<[^<>\s]+>/g)].map((m) => m[0]);
}

const VERDICTS: AuthVerdict[] = ['pass', 'fail', 'softfail', 'neutral', 'none'];

/**
 * authserv-ids of the receiving service whose Authentication-Results we trust. Cloudflare Email Routing
 * prepends `Authentication-Results: mx.cloudflare.net; dkim=… header.d=…; dmarc=… header.from=…; spf=… smtp.mailfrom=…`
 * above every header the sender wrote (the same value also goes into its ARC-Authentication-Results i=1).
 */
const TRUSTED_AUTHSERV = ['mx.cloudflare.net'];

/**
 * Tokens of one Authentication-Results value (RFC 8601 §2.2): words, `=` and `;`, with comments dropped.
 * A word runs to whitespace, `=`, `;` or a comment; a quoted string (backslash escapes kept) is part of the word
 * it sits in, so `"a)b;c"@evil.example` is one word. Comments nest, take backslash escapes, and a quoted string
 * inside one is skipped whole: the sender's own text that Cloudflare repeats in a comment (`domain of "a)b"@…`)
 * cannot end the comment early. An unclosed quote or comment runs to the end of the value, which can only hide
 * results, never add one.
 */
export function authTokens(value: string): string[] {
  const out: string[] = [];
  let word = '';
  let has = false;
  const end = () => {
    if (has) out.push(word);
    word = '';
    has = false;
  };
  /** Index just past the quoted string that starts at `i` (or the end of the value when it is not closed). */
  const quoted = (i: number) => {
    let j = i + 1;
    while (j < value.length && value[j] !== '"') j += value[j] === '\\' ? 2 : 1;
    return Math.min(j + 1, value.length);
  };
  for (let i = 0; i < value.length; ) {
    const ch = value[i]!;
    if (ch === '"') {
      const j = quoted(i);
      word += value.slice(i, j);
      has = true;
      i = j;
    } else if (ch === '(') {
      end();
      let depth = 0;
      while (i < value.length) {
        const c = value[i]!;
        if (c === '\\') i += 2;
        else if (c === '"') i = quoted(i);
        else {
          if (c === '(') depth++;
          else if (c === ')') depth--;
          i++;
          if (depth === 0) break;
        }
      }
    } else if (ch === '=' || ch === ';') {
      end();
      out.push(ch);
      i++;
    } else if (/\s/.test(ch)) {
      end();
      i++;
    } else {
      word += ch;
      has = true;
      i++;
    }
  }
  end();
  return out;
}

interface MethodResult {
  verdict: AuthVerdict;
  /** `ptype.property` → value as written (quotes kept), e.g. `header.d` → `example.com`. */
  props: Map<string, string>;
}

/** permerror and policy are a fail; temperror (a DNS timeout at the receiver) says nothing about the sender. */
function toVerdict(result: string): AuthVerdict {
  const v = result.toLowerCase();
  if ((VERDICTS as string[]).includes(v)) return v as AuthVerdict;
  return v === 'permerror' || v === 'policy' ? 'fail' : 'unknown';
}

/** The results in one Authentication-Results value by method, or null when another service wrote it. */
function readTrusted(value: string): Map<string, MethodResult[]> | null {
  const groups: string[][] = [[]];
  for (const t of authTokens(value)) {
    if (t === ';') groups.push([]);
    else groups[groups.length - 1]!.push(t);
  }
  const [head, ...resinfos] = groups;
  // authserv-id [version]: the version, when there, is a separate word.
  if (!head?.length || !TRUSTED_AUTHSERV.includes(head[0]!.toLowerCase())) return null;
  const out = new Map<string, MethodResult[]>();
  for (const r of resinfos) {
    // method[/version] = result, then reason= and ptype.property=value pairs in any order.
    const method = r[0]?.match(/^([a-z0-9_-]+)(?:\/\d+)?$/i)?.[1]?.toLowerCase();
    if (!method || r[1] !== '=' || !r[2] || !/^[a-z]+$/i.test(r[2])) continue;
    const props = new Map<string, string>();
    for (let i = 3; i + 2 < r.length; i++) {
      if (r[i + 1] !== '=') continue;
      const key = r[i]!.toLowerCase();
      if (/^[a-z0-9_-]+\.[a-z0-9_-]+$/.test(key) && r[i + 2] !== '=' && !props.has(key)) props.set(key, r[i + 2]!);
      i += 2;
    }
    out.set(method, [...(out.get(method) ?? []), { verdict: toVerdict(r[2]), props }]);
  }
  return out;
}

/**
 * One verdict for a method: any fail is fail. A pass counts only when every other result for the method is a pass
 * too (or, with `passes`, only for results it accepts: DKIM checks each signature's domain); otherwise the first
 * result that is neither pass nor unknown. A second result can therefore only lower a verdict, never raise it.
 */
function combine(results: MethodResult[], passes?: (r: MethodResult) => boolean): AuthVerdict {
  if (results.some((r) => r.verdict === 'fail')) return 'fail';
  const known = results.filter((r) => r.verdict !== 'unknown');
  const passed = known.filter((r) => r.verdict === 'pass');
  if (passes) {
    // Several DKIM signatures are normal: one aligned pass is enough.
    if (passed.some(passes)) return 'pass';
    // A valid signature, but for some other domain: it says nothing about the From address.
    if (passed.length) return 'neutral';
  } else if (passed.length && passed.length === known.length) return 'pass';
  return known.find((r) => r.verdict !== 'pass')?.verdict ?? 'unknown';
}

/**
 * The domain of a property value: after the last `@` outside quotes (`"a@bank.example"@evil.example` is
 * evil.example), or the value itself; a value that is one quoted string is read inside its quotes.
 */
function domainOf(value: string | undefined): string | null {
  if (!value) return null;
  let v = value;
  const whole = v.match(/^"((?:[^"\\]|\\.)*)"$/s);
  if (whole) v = whole[1]!.replace(/\\(.)/g, '$1');
  let at = -1;
  let q = false;
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '\\' && q) i++;
    else if (v[i] === '"') q = !q;
    else if (v[i] === '@' && !q) at = i;
  }
  const d = v.slice(at + 1).toLowerCase().replace(/\.$/, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : null;
}

/** Relaxed alignment without a public-suffix list: the same domain, or one inside the other. */
function aligned(signing: string | undefined, fromDomain: string | null): boolean {
  const d = domainOf(signing);
  if (!d || !fromDomain) return false;
  return d === fromDomain || fromDomain.endsWith(`.${d}`) || d.endsWith(`.${fromDomain}`);
}

/**
 * Read SPF/DKIM/DMARC from one Authentication-Results value: the topmost field of the message (see
 * authResultsFromSource), and only when the receiving service (TRUSTED_AUTHSERV) wrote it. A method with any fail
 * is fail. A DKIM pass counts only for a signature whose domain (header.d, or header.i) aligns with the From
 * domain, unless DMARC passed.
 */
export function parseAuthResults(value: string | null | undefined, fromHeader: string | null | undefined): AuthResults {
  const unknown: AuthResults = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  if (!value) return unknown;
  const results = readTrusted(value);
  if (!results) return unknown;
  const of = (method: string) => results.get(method) ?? [];
  const dmarc = combine(of('dmarc'));
  const from = parseMailbox(fromHeader)?.address ?? null;
  const fromDomain = from ? from.slice(from.lastIndexOf('@') + 1) : null;
  const dkim = combine(of('dkim'), (r) => dmarc === 'pass' || aligned(r.props.get('header.d'), fromDomain) || aligned(r.props.get('header.i'), fromDomain));
  return { spf: combine(of('spf')), dkim, dmarc };
}

/**
 * SPF/DKIM/DMARC as the receiving service saw them, from the message source: the topmost `Authentication-Results`
 * field of the header block (headerBlock: no body byte is read). `Headers.get` joins every field of the name with
 * ", ", and a sender's own field below can then bleed into Cloudflare's through an odd quote or bracket, so the
 * joined value is never read. When the top field is missing or another service wrote it, every result is unknown
 * and the fields below it are not looked at.
 */
export function authResultsFromSource(block: string, fromHeader: string | null | undefined): AuthResults {
  return parseAuthResults(topHeaderField(block, 'authentication-results'), fromHeader);
}

/** Header Date → ISO string, or null when it cannot be read. */
export function parseHeaderDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
