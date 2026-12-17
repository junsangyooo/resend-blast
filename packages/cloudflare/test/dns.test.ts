/** DNS records (src/dns.ts): TXT content written the way Cloudflare's API documents it, and read back as one value. */
import { describe, expect, it } from 'vitest';
import { createCloudflare, createDnsRecord, listDnsRecordsNamed, txtContent, txtValue } from '../src/index.ts';
import { createFakeCloudflare, UA } from './fake-cloudflare.ts';

const client = (fake: ReturnType<typeof createFakeCloudflare>) => createCloudflare({ token: fake.state.token, userAgent: UA, fetch: fake.fetch });

describe('TXT content', () => {
  it('is written as quoted character strings of at most 255 bytes each', () => {
    expect(txtContent('v=spf1 include:amazonses.com ~all')).toBe('"v=spf1 include:amazonses.com ~all"');
    const key = `p=${'A'.repeat(400)}`;
    const long = txtContent(key);
    expect(long).toBe(`"${key.slice(0, 255)}" "${key.slice(255)}"`);
    expect(txtValue(long)).toBe(key);
    // Quotes and backslashes inside are escaped, and read back as they were.
    expect(txtValue(txtContent('a"b\\c'))).toBe('a"b\\c');
    // A multi-byte character is never split.
    const wide = 'é'.repeat(200);
    expect(txtContent(wide).split('" "').length).toBe(2);
    expect(txtValue(txtContent(wide))).toBe(wide);
  });

  it('is read as one value: one pair of quotes off, split strings joined; anything else as it is', () => {
    expect(txtValue('"v=spf1 include:amazonses.com ~all"')).toBe('v=spf1 include:amazonses.com ~all');
    expect(txtValue('"v=spf1 include:_spf.example.net" " ~all"')).toBe('v=spf1 include:_spf.example.net ~all');
    expect(txtValue('v=spf1 a ~all')).toBe('v=spf1 a ~all');
    expect(txtValue('x "y"')).toBe('x "y"');
  });

  it('a quote on one side only is closed (or opened) when that makes quoted strings, else dropped', () => {
    const spf = 'v=spf1 include:amazonses.com ~all';
    expect(txtValue(`"${spf}`)).toBe(spf);
    expect(txtValue(`${spf}"`)).toBe(spf);
    expect(txtValue(`  "${spf}  `)).toBe(spf);
    expect(txtValue('"v=spf1 include:amazon" "ses.com ~all')).toBe(spf);
    expect(txtValue('v=spf1 include:amazon" "ses.com ~all"')).toBe(spf);
    expect(txtValue('"unclosed')).toBe('unclosed');
    // Quoted (as Resend's GET answers) around a value that had a stray quote of its own.
    expect(txtValue(`"${spf}""`)).toBe(spf);
    expect(txtValue(`""${spf}"`)).toBe(spf);
    // Odd quotes inside, not at an end: left for the caller to refuse.
    expect(txtValue('v=spf1 a"b ~all')).toBe('v=spf1 a"b ~all');
  });

  it('createDnsRecord sends TXT quoted (DNS only, automatic TTL); the fake refuses a string over 255 bytes, as Cloudflare does', async () => {
    const fake = createFakeCloudflare();
    const cf = client(fake);
    const key = `p=${'B'.repeat(300)}`;
    await createDnsRecord(cf, 'zone1', { type: 'TXT', name: 'resend._domainkey.example.com', content: key, comment: 'example' });
    const sent = fake.requests.find((r) => r.method === 'POST')!.body as { content: string; ttl: number; proxied: boolean };
    expect(sent).toMatchObject({ content: `"${key.slice(0, 255)}" "${key.slice(255)}"`, ttl: 1, proxied: false });
    expect((await listDnsRecordsNamed(cf, 'zone1', 'resend._domainkey.example.com')).map((r) => txtValue(r.content))).toEqual([key]);
    // Written raw, one long string: refused.
    await expect(cf.send('POST', '/zones/zone1/dns_records', { type: 'TXT', name: 'x.example.com', content: `"${key}"`, ttl: 1 })).rejects.toMatchObject({ kind: 'invalid' });
    // The same value again (quoted or not): identical record.
    await expect(cf.send('POST', '/zones/zone1/dns_records', { type: 'TXT', name: 'resend._domainkey.example.com', content: `"${key.slice(0, 255)}" "${key.slice(255)}"`, ttl: 1 })).rejects.toBeTruthy();
  });
});
