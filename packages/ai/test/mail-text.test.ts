import { describe, expect, it } from 'vitest';
import { extractMailText, MAIL_TEXT_MAX_BYTES } from '../src/index.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

describe('extractMailText', () => {
  it('reads a single text/plain body', () => {
    expect(extractMailText(enc('From: a@example.com\r\nSubject: hi\r\n\r\nHello\r\nthere\r\n'))).toBe('Hello\nthere');
  });

  it('prefers text/plain in multipart/alternative and decodes quoted-printable UTF-8', () => {
    const raw = [
      'Content-Type: multipart/alternative; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '=EC=95=88=EB=85=95=ED=95=98=EC=84=B8=EC=9A=94 soft=',
      'break',
      '--b1',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>HTML version</p>',
      '--b1--',
      '',
    ].join('\r\n');
    expect(extractMailText(enc(raw))).toBe('안녕하세요 softbreak');
  });

  it('falls back to stripped HTML inside nested multipart with base64', () => {
    const html = '<html><head><style>p{color:red}</style></head><body><p>First&nbsp;line</p><div>Second &amp; last</div><script>x()</script></body></html>';
    const raw = [
      'Content-Type: multipart/mixed; boundary=outer',
      '',
      '--outer',
      'Content-Type: multipart/alternative; boundary=inner',
      '',
      '--inner',
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(enc(html)),
      '--inner--',
      '--outer',
      'Content-Type: application/pdf; name=a.pdf',
      'Content-Transfer-Encoding: base64',
      '',
      'JVBERi0xLjQK',
      '--outer--',
    ].join('\r\n');
    expect(extractMailText(enc(raw))).toBe('First line\nSecond & last');
  });

  it('decodes a legacy charset (EUC-KR label ks_c_5601-1987)', () => {
    // "가나" in EUC-KR
    const body = String.fromCharCode(0xb0, 0xa1, 0xb3, 0xaa);
    const raw = `Content-Type: text/plain; charset=ks_c_5601-1987\r\nContent-Transfer-Encoding: base64\r\n\r\n${btoa(body)}\r\n`;
    expect(extractMailText(enc(raw))).toBe('가나');
  });

  it('reads only the first 64 KiB and caps the result, fast', () => {
    const big = enc(`Content-Type: text/plain\r\n\r\n${'word '.repeat(200_000)}`);
    expect(big.length).toBeGreaterThan(MAIL_TEXT_MAX_BYTES * 10);
    const t0 = performance.now();
    const text = extractMailText(big, 4000);
    const ms = performance.now() - t0;
    expect(text.length).toBe(4000);
    expect(ms).toBeLessThan(20);
  });

  it('returns empty when there is no text part', () => {
    const raw = 'Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: image/png\r\n\r\nAAAA\r\n--x--\r\n';
    expect(extractMailText(enc(raw))).toBe('');
  });
});
