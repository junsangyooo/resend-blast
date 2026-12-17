import { describe, expect, it } from 'vitest';
import { buildFrameDoc, hasRemoteImages, listedAttachments, parseRaw, previewText, toParsedUpdate, type ParsedMail } from './parse';
import { authFailed, authPassed, hasUndecodedWords, needsHeaderFix } from './headers';

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

const RAW = [
  'From: =?UTF-8?B?' + b64('이하린') + '?= <harin@example.org>',
  'To: help@example.com',
  'Reply-To: Desk <desk@example.org>, Team: a@example.org, b@example.org;',
  'Subject: =?UTF-8?B?' + b64('12월 워크숍 문의') + '?=',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: multipart/related; boundary="b2"',
  '',
  '--b2',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>안녕하세요.</p><p>문의드립니다.<img src="cid:logo1"></p>',
  '--b2',
  'Content-Type: image/png',
  'Content-ID: <logo1>',
  'Content-Disposition: inline',
  'Content-Transfer-Encoding: base64',
  '',
  'iVBORw0KGgo=',
  '--b2--',
  '--b1',
  'Content-Type: application/pdf; name="quote.pdf"',
  'Content-Disposition: attachment; filename="quote.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  b64('%PDF-1.4 sample'),
  '--b1--',
  '',
].join('\r\n');

const mail = (over: Partial<ParsedMail>): ParsedMail => ({ subject: null, fromName: null, replyTo: [], html: null, text: null, attachments: [], ...over });

describe('parseRaw', () => {
  it('decodes headers, html and attachments; inline cid images are not listed', async () => {
    const m = await parseRaw(new Blob([RAW]));
    expect(m.subject).toBe('12월 워크숍 문의');
    expect(m.fromName).toBe('이하린');
    expect(m.replyTo).toEqual(['desk@example.org', 'a@example.org', 'b@example.org']);
    expect(m.html).toContain('<p>안녕하세요.</p>');
    expect(m.attachments.map((a) => a.contentId)).toContain('logo1');
    expect(listedAttachments(m).map((a) => a.filename)).toEqual(['quote.pdf']);

    const update = toParsedUpdate(m, true);
    expect(update.preview).toBe('안녕하세요. 문의드립니다.');
    expect(update.hasAttachments).toBe(true);
    expect(update.attachments).toEqual([{ filename: 'quote.pdf', contentType: 'application/pdf', size: 15 }]);
    expect(update.subject).toBe('12월 워크숍 문의');
    expect(update.fromName).toBe('이하린');
  });
});

describe('previewText', () => {
  it('prefers the text part', () => {
    expect(previewText(mail({ text: '  plain body ', html: '<p>html</p>' }))).toBe('plain body');
  });
  it('turns html blocks into spaces and drops style/script', () => {
    const html = '<style>p{color:red}</style><p>됩니다.</p><p>지금<br>확인</p><script>x()</script>';
    expect(previewText(mail({ html })).replace(/\s+/g, ' ')).toBe('됩니다. 지금 확인');
  });
  it('is empty without a body', () => {
    expect(previewText(mail({}))).toBe('');
  });
});

describe('toParsedUpdate', () => {
  it('caps the preview at 280 characters and leaves headers out unless asked', () => {
    const u = toParsedUpdate(mail({ text: 'a '.repeat(400), subject: 'S' }), false);
    expect(u.preview.length).toBe(280);
    expect('subject' in u).toBe(false);
  });
});

describe('hasRemoteImages', () => {
  it('finds http(s) images and css urls, ignores data and cid', () => {
    expect(hasRemoteImages('<img src="https://example.com/a.png">')).toBe(true);
    expect(hasRemoteImages('<td background=http://example.com/bg.png>')).toBe(true);
    expect(hasRemoteImages('<div style="background:url(\'https://example.com/x\')">')).toBe(true);
    expect(hasRemoteImages('<img src="cid:logo"><img src="data:image/png;base64,AA">')).toBe(false);
    expect(hasRemoteImages(null)).toBe(false);
  });
});

describe('buildFrameDoc', () => {
  it('blocks remote images until allowed and never allows scripts', () => {
    const m = mail({ html: '<img src="https://example.com/t.png">' });
    const blocked = buildFrameDoc(m, { allowRemote: false, cidUrls: new Map() });
    expect(blocked).toContain("default-src 'none'; img-src data: blob:;");
    expect(blocked).not.toContain('script-src');
    const allowed = buildFrameDoc(m, { allowRemote: true, cidUrls: new Map() });
    expect(allowed).toContain('img-src data: blob: https: http:');
  });
  it('swaps cid references for blob urls', () => {
    const doc = buildFrameDoc(mail({ html: '<img src="cid:logo1">' }), { allowRemote: false, cidUrls: new Map([['logo1', 'blob:x/1']]) });
    expect(doc).toContain('<img src="blob:x/1">');
  });
  it('escapes plain text and links its urls', () => {
    const doc = buildFrameDoc(mail({ text: '<b>hi</b> https://example.com/a?b=1' }), { allowRemote: false, cidUrls: new Map() });
    expect(doc).toContain('&lt;b&gt;hi&lt;/b&gt;');
    expect(doc).toContain('<a href="https://example.com/a?b=1">https://example.com/a?b=1</a>');
  });
});

describe('headers', () => {
  it('detects undecoded encoded-words', () => {
    expect(hasUndecodedWords('=?EUC-KR?B?x9GxuQ==?=')).toBe(true);
    expect(hasUndecodedWords('계정 확인 필요')).toBe(false);
    expect(needsHeaderFix({ subject: 'ok', from: { name: '=?UTF-8?Q?a?=' } })).toBe(true);
    expect(needsHeaderFix({ subject: 'ok', from: { name: null } })).toBe(false);
  });
  it('auth verdicts', () => {
    expect(authFailed({ spf: 'pass', dkim: 'pass', dmarc: 'fail' })).toBe(true);
    expect(authFailed({ spf: 'fail', dkim: 'none', dmarc: 'none' })).toBe(true);
    expect(authFailed({ spf: 'fail', dkim: 'pass', dmarc: 'none' })).toBe(false);
    expect(authPassed({ spf: 'pass', dkim: 'pass', dmarc: 'pass' })).toBe(true);
    expect(authPassed({ spf: 'pass', dkim: 'none', dmarc: 'pass' })).toBe(false);
  });
});
