/** Input checks shared by the setup, domain and connection routes. */
export { isEmail } from '@email-blast/core/recipients';
export { isValidTimeZone as isTimezone } from '@email-blast/core/kst';

/** A DNS name with at least two labels (example.com, mail.example.org). */
export function isDomain(s: string): boolean {
  return s.length <= 253 && /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(s);
}

/** Cloudflare ids (32 hex) and test ids: safe as a URL path segment. */
export function isId(s: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(s);
}

/** A plan limit: a positive whole number, or null for "no limit". */
export function isLimit(v: unknown): v is number | null {
  return v === null || (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100_000_000);
}
