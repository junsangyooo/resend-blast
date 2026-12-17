/**
 * A failed recipient's error as a short cause: SMTP status codes from the receiving server ("550 5.1.1 …") and the
 * queue's own codes map to a fixed phrase, with the code kept in brackets. Anything else stays as it came.
 */
export type FailureKind = 'no_address' | 'no_domain' | 'mailbox_full' | 'mailbox_disabled' | 'policy' | 'temporary' | 'rejected' | 'network' | 'interrupted' | 'timeout';

/** Enhanced status codes (RFC 3463) first: they say more than the basic reply code. */
const ENHANCED: [RegExp, FailureKind][] = [
  [/^5\.1\.[013]$/, 'no_address'],
  [/^5\.1\.10$/, 'no_address'],
  [/^5\.4\.4$|^5\.1\.2$/, 'no_domain'],
  [/^[45]\.2\.2$/, 'mailbox_full'],
  [/^5\.2\.1$/, 'mailbox_disabled'],
  [/^5\.7\.\d+$/, 'policy'],
  [/^4\.\d+\.\d+$/, 'temporary'],
  [/^5\.\d+\.\d+$/, 'rejected'],
];

const BASIC: [RegExp, FailureKind][] = [
  [/^55[03]$/, 'no_address'],
  [/^552$/, 'mailbox_full'],
  [/^554$/, 'rejected'],
  [/^4\d\d$/, 'temporary'],
  [/^5\d\d$/, 'rejected'],
];

export interface Failure {
  /** null: nothing known matched; show `raw` as it is. */
  kind: FailureKind | null;
  /** The status code(s) to keep next to the phrase, e.g. "550 5.1.1". */
  code: string | null;
  raw: string;
}

export function describeFailure(error: string): Failure {
  const raw = error.trim();
  if (raw === 'network' || raw === 'interrupted' || raw === 'timeout') return { kind: raw, code: null, raw };
  const enhanced = raw.match(/\b([245]\.\d{1,3}\.\d{1,3})\b/)?.[1] ?? null;
  const basic = raw.match(/(?:^|[^\d.])([245]\d\d)(?=[\s-]|$)/)?.[1] ?? null;
  const code = [basic, enhanced].filter(Boolean).join(' ') || null;
  const kind = (enhanced && ENHANCED.find(([re]) => re.test(enhanced))?.[1]) || (basic && BASIC.find(([re]) => re.test(basic))?.[1]) || null;
  return { kind, code: kind ? code : null, raw };
}
