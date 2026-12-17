import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { authResultsFromSource, authTokens, decodeMimeWords, headerBlock, parseAddressList, parseAuthResults, parseMailbox, parseMessageIds, rawHeaderValue } from '../src/mail/headers';
import { storeIncoming } from '../src/mail/receive';

describe('decodeMimeWords', () => {
  it('decodes base64 UTF-8 Korean', () => {
    expect(decodeMimeWords('=?UTF-8?B?7JWI64WV7ZWY7IS47JqU?=')).toBe('안녕하세요');
  });
  it('decodes quoted-printable and joins adjacent words', () => {
    expect(decodeMimeWords('=?utf-8?Q?Caf=C3=A9_menu?= =?utf-8?Q?_today?=')).toBe('Café menu today');
  });
  it('joins the bytes of adjacent words in one charset, so a character split across them survives (RCV-m2)', () => {
    // '안녕' is EC 95 88 EB 85 95: the first word ends inside the second character.
    expect(decodeMimeWords('=?UTF-8?B?7JWI6w==?= =?UTF-8?B?hZU=?=')).toBe('안녕');
    expect(decodeMimeWords('=?UTF-8?Q?=EC=95=88=EB?= =?UTF-8?Q?=85=95?= end')).toBe('안녕 end');
    // Different charsets are decoded word by word; a broken run stays as it was.
    expect(decodeMimeWords('=?UTF-8?B?7JWI?= =?ISO-8859-1?Q?caf=E9?=')).toBe('안café');
    expect(decodeMimeWords('=?UTF-8?B?7JWI6w==?= x')).toBe('=?UTF-8?B?7JWI6w==?= x');
  });
  it('leaves an unknown charset encoded', () => {
    expect(decodeMimeWords('=?x-unknown?B?AAAA?=')).toBe('=?x-unknown?B?AAAA?=');
  });
});

describe('parseMailbox', () => {
  it('reads name and address', () => {
    expect(parseMailbox('"Lee, Harin" <Harin.Lee@Brightlab.example>')).toEqual({
      address: 'harin.lee@brightlab.example',
      name: 'Lee, Harin',
    });
  });
  it('reads an encoded name', () => {
    expect(parseMailbox('=?UTF-8?B?7J207ZWY66aw?= <harin.lee@brightlab.example>')?.name).toBe('이하린');
  });
  it('reads a bare address', () => {
    expect(parseMailbox('jiwoo.lee@example.org')).toEqual({ address: 'jiwoo.lee@example.org', name: null });
  });
});

describe('lists and ids', () => {
  it('splits address lists outside quotes', () => {
    expect(parseAddressList('"Kim, Hana" <hana.kim@brightlab.example>, info@example.com')).toEqual([
      'hana.kim@brightlab.example',
      'info@example.com',
    ]);
  });
  it('extracts message ids', () => {
    expect(parseMessageIds('<a@x> <b@y>\r\n <c@z>')).toEqual(['<a@x>', '<b@y>', '<c@z>']);
  });
});

describe('Authentication-Results', () => {
  // The shape Cloudflare Email Routing prepends above the sender's own headers.
  const CF = (results: string) => `mx.cloudflare.net; ${results}`;
  const PASS = CF(
    'dkim=pass header.d=brightlab.example header.s=s1 header.b=AbCdEf12; dmarc=pass header.from=brightlab.example policy.dmarc=none; ' +
      'spf=pass (mx.cloudflare.net: domain of harin@brightlab.example designates 192.0.2.10 as permitted sender) smtp.mailfrom=harin@brightlab.example; ' +
      'arc=none smtp.remote-ip=192.0.2.10',
  );
  const FROM = 'Harin <harin@brightlab.example>';
  /** A header block as it arrives (fields top to bottom, From last), read the way receive.ts reads it. */
  const block = (...pairs: [string, string][]) => headerBlock(new TextEncoder().encode([...pairs.map(([k, v]) => `${k}: ${v}`), `From: ${FROM}`, '', 'body'].join('\r\n')));
  const read = (...pairs: [string, string][]) => authResultsFromSource(block(...pairs), FROM);
  const unknown = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };

  it('reads spf/dkim/dmarc from the field Cloudflare wrote', () => {
    expect(read(['Authentication-Results', PASS])).toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  });

  it('is unknown when the message has no Authentication-Results field (top field missing)', () => {
    expect(read()).toEqual(unknown);
    expect(read(['X-Authentication-Results', PASS], ['ARC-Authentication-Results', `i=1; ${PASS}`])).toEqual(unknown);
    expect(parseAuthResults(null, FROM)).toEqual(unknown);
  });

  it('ignores a forged field below the topmost one', () => {
    const forged = 'mx.cloudflare.net; spf=pass smtp.mailfrom=bank.example; dkim=pass header.d=brightlab.example; dmarc=pass header.from=brightlab.example';
    const top = CF('dkim=none; dmarc=fail header.from=brightlab.example; spf=fail smtp.mailfrom=attacker@evil.example');
    expect(read(['Authentication-Results', top], ['Authentication-Results', forged])).toEqual({ spf: 'fail', dkim: 'none', dmarc: 'fail' });
  });

  it('a top field from another service is not trusted, even with Cloudflare\'s field below it', () => {
    expect(read(['ARC-Authentication-Results', `i=1; ${PASS}`])).toEqual(unknown);
    expect(read(['Authentication-Results', 'mx.evil.example; spf=pass; dkim=pass header.d=brightlab.example; dmarc=pass'])).toEqual(unknown);
    expect(read(['Authentication-Results', 'mx.evil.example; spf=pass'], ['Authentication-Results', PASS])).toEqual(unknown);
    // A look-alike id, or Cloudflare's name inside a comment, is not Cloudflare.
    expect(read(['Authentication-Results', `mx.cloudflare.net.evil.example; spf=pass; dkim=pass; dmarc=pass`], ['Authentication-Results', PASS])).toEqual(unknown);
    expect(read(['Authentication-Results', `(mx.cloudflare.net) x.example; spf=pass; dkim=pass; dmarc=pass`])).toEqual(unknown);
  });

  it('the merge attack: a quoted ")" in the top field cannot pull a forged field below into it (verify-ar-merge2)', () => {
    // Cloudflare repeats the sender-chosen MAIL FROM in its SPF comment; the field below opens with a stray quote.
    const top = CF(
      'dkim=none; dmarc=none header.from=bank.example; spf=softfail (mx.cloudflare.net: domain of "a)b"@evil.example does not designate 192.0.2.1 as permitted sender) smtp.mailfrom="a)b"@evil.example',
    );
    const forged = 'x"; dkim=pass header.d=bank.example; dmarc=pass header.from=bank.example; spf=pass';
    const bank = 'Bank <security@bank.example>';
    const src = headerBlock(new TextEncoder().encode(`Authentication-Results: ${top}\r\nAuthentication-Results: ${forged}\r\nFrom: ${bank}\r\n\r\nverify body`));
    expect(authResultsFromSource(src, bank)).toEqual({ spf: 'softfail', dkim: 'none', dmarc: 'none' });
    // The joined Headers value is what turned this into pass/pass/pass: it is not read any more.
    const joined = new Headers([['Authentication-Results', top], ['Authentication-Results', forged]]).get('authentication-results');
    expect(parseAuthResults(joined, bank)).not.toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  });

  it('quoted strings and escapes inside the top field add no result', () => {
    // A quoted local part holding ";" and "=" in the SPF comment and the property.
    const top = CF('dkim=none; dmarc=fail; spf=fail (domain of "a);dkim=pass header.d=brightlab.example;(b"@evil.example) smtp.mailfrom="a);dkim=pass;\\"x"@evil.example');
    expect(read(['Authentication-Results', top])).toEqual({ spf: 'fail', dkim: 'none', dmarc: 'fail' });
    // An unclosed quote hides what follows; it never adds a pass.
    expect(read(['Authentication-Results', CF('spf=none smtp.mailfrom="x; dkim=pass header.d=brightlab.example; dmarc=pass')])).toEqual({ spf: 'none', dkim: 'unknown', dmarc: 'unknown' });
  });

  it('nested comments (with escaped brackets) are skipped whole', () => {
    const top = CF('spf=fail (a (nested; dkim=pass) \\) still; dmarc=pass (deeper (x)) comment) smtp.mailfrom=x@evil.example; dkim=none; dmarc=fail');
    expect(read(['Authentication-Results', top])).toEqual({ spf: 'fail', dkim: 'none', dmarc: 'fail' });
    expect(authTokens('a (b (c) d) e')).toEqual(['a', 'e']);
    // An unclosed comment runs to the end: the results inside it are not read.
    expect(read(['Authentication-Results', CF('spf=pass (open; dkim=pass header.d=brightlab.example; dmarc=pass')])).toEqual({ spf: 'pass', dkim: 'unknown', dmarc: 'unknown' });
  });

  it('a folded top field is read across its lines, and only to its end', () => {
    const folded = 'mx.cloudflare.net;\r\n\tdkim=pass header.d=brightlab.example header.s=s1;\r\n dmarc=pass header.from=brightlab.example;\r\n\tspf=pass smtp.mailfrom=harin@brightlab.example';
    expect(read(['Authentication-Results', folded])).toEqual({ spf: 'pass', dkim: 'pass', dmarc: 'pass' });
    // The next field starts at column 0: not part of it.
    const top = 'mx.cloudflare.net; dkim=none;\r\n dmarc=fail header.from=brightlab.example;\r\n spf=fail smtp.mailfrom=x@evil.example';
    expect(read(['Authentication-Results', top], ['X-Spam', 'no; spf=pass; dkim=pass header.d=brightlab.example; dmarc=pass'])).toEqual({ spf: 'fail', dkim: 'none', dmarc: 'fail' });
  });

  it('a second result for SPF or DMARC can lower a verdict, never raise it', () => {
    expect(read(['Authentication-Results', CF('spf=softfail smtp.mailfrom=x@evil.example; spf=pass; dkim=none; dmarc=none; dmarc=pass')])).toEqual({
      spf: 'softfail',
      dkim: 'none',
      dmarc: 'none',
    });
  });

  it('a fail for a method is a fail, whatever else passed', () => {
    const top = CF('dkim=fail header.d=x.example; dkim=pass header.d=brightlab.example; spf=pass smtp.mailfrom=brightlab.example; dmarc=pass header.from=brightlab.example');
    expect(read(['Authentication-Results', top])).toEqual({ spf: 'pass', dkim: 'fail', dmarc: 'pass' });
    expect(read(['Authentication-Results', CF('spf=permerror; dkim=none; dmarc=none')])).toEqual({ spf: 'fail', dkim: 'none', dmarc: 'none' });
  });

  it('a temperror (a lookup timeout at the receiver) is unknown, not a fail (RCV-m1)', () => {
    expect(read(['Authentication-Results', CF('spf=temperror; dkim=temperror; dmarc=temperror')])).toEqual(unknown);
    expect(read(['Authentication-Results', CF('dkim=temperror; dkim=pass header.d=brightlab.example; spf=pass; dmarc=pass')]).dkim).toBe('pass');
  });

  it('counts a DKIM pass only for a signing domain aligned with From, unless DMARC passed', () => {
    const dkim = (d: string, dmarc = 'none') => read(['Authentication-Results', CF(`dkim=pass ${d}; spf=none; dmarc=${dmarc}`)]).dkim;
    expect(dkim('header.d=evil.example')).toBe('neutral');
    expect(dkim('header.d=evil.example', 'fail')).toBe('neutral');
    expect(dkim('header.d=mail.brightlab.example')).toBe('pass');
    expect(dkim('header.i=@brightlab.example')).toBe('pass');
    expect(dkim('header.d=evil.example', 'pass')).toBe('pass');
    // The identity's domain is after the last @ outside quotes.
    expect(dkim('header.d=evil.example header.i="x@brightlab.example"@evil.example')).toBe('neutral');
  });

  it('reads nothing out of comments', () => {
    const top = CF('spf=fail (spf=pass; dkim=pass header.d=brightlab.example; dmarc=pass) smtp.mailfrom=x@evil.example; dkim=none; dmarc=fail');
    expect(read(['Authentication-Results', top])).toEqual({ spf: 'fail', dkim: 'none', dmarc: 'fail' });
  });

  it('stores what the top field says, not the joined value (the local Worker stored pass/pass/pass)', async () => {
    const top = CF(
      'dkim=none; dmarc=none header.from=bank.example; spf=softfail (mx.cloudflare.net: domain of "a)b"@evil.example does not designate 192.0.2.1 as permitted sender) smtp.mailfrom="a)b"@evil.example',
    );
    const forged = 'x"; dkim=pass header.d=bank.example; dmarc=pass header.from=bank.example; spf=pass';
    const source = `Authentication-Results: ${top}\r\nAuthentication-Results: ${forged}\r\nFrom: Bank <security@bank.example>\r\nTo: hello@example.com\r\nSubject: verify-ar-merge2\r\nMessage-ID: <verify-ar-merge2@evil.example>\r\n\r\nverify body\r\n`;
    const bytes = new TextEncoder().encode(source);
    // Headers as the runtime gives them: both fields, joined by get().
    const headers = new Headers();
    headers.append('Authentication-Results', top);
    headers.append('Authentication-Results', forged);
    headers.append('From', 'Bank <security@bank.example>');
    headers.append('Message-ID', '<verify-ar-merge2@evil.example>');
    const stored = await storeIncoming(env, {
      from: 'security@bank.example',
      to: 'hello@example.com',
      headers,
      raw: new Response(bytes).body as ReadableStream<Uint8Array>,
      rawSize: bytes.byteLength,
    });
    expect(await env.DB.prepare('SELECT spf, dkim, dmarc FROM messages WHERE id = ?').bind(stored.id).first()).toEqual({ spf: 'softfail', dkim: 'none', dmarc: 'none' });
  });
});

describe('8-bit header bytes (RCV-m3)', () => {
  // '한글 문의' in EUC-KR, as some Korean mailers send it without encoded-words.
  const eucKr = [0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0xb9, 0xae, 0xc0, 0xc7];
  const raw = (subject: number[]) =>
    Uint8Array.from([...new TextEncoder().encode('From: a@sender.example\r\nSubject: '), ...subject, ...new TextEncoder().encode('\r\n\r\nbody\r\n')]);

  it('reads a header from the source as UTF-8, else EUC-KR', () => {
    expect(rawHeaderValue(raw(eucKr), 'subject')).toBe('한글 문의');
    expect(rawHeaderValue(raw([...new TextEncoder().encode('한글 문의')]), 'Subject')).toBe('한글 문의');
    expect(rawHeaderValue(raw(eucKr), 'cc')).toBeNull();
  });

  it('stores the decoded subject when the header arrived as raw bytes', async () => {
    const bytes = raw(eucKr);
    const stored = await storeIncoming(env, {
      from: 'a@sender.example',
      to: 'help@example.com',
      headers: new Headers({ From: 'a@sender.example', Subject: String.fromCharCode(...eucKr) }),
      raw: new Response(bytes).body as ReadableStream<Uint8Array>,
      rawSize: bytes.byteLength,
    });
    expect(await env.DB.prepare('SELECT subject FROM messages WHERE id = ?').bind(stored.id).first()).toEqual({ subject: '한글 문의' });
  });
});
