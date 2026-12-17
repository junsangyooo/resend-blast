import type { AuthResults } from '@email-blast/api';

/** "Suspected spam" (one rule with the Worker's list filter and AI skip). */
export { authFailed } from '@email-blast/api';

/** True when a header value still holds an RFC 2047 encoded-word the Worker could not decode. */
export function hasUndecodedWords(s: string): boolean {
  return /=\?[^?]+\?[bBqQ]\?[^?]*\?=/.test(s);
}

/** Subject or sender name needs the client's decoder (written back with the parsed preview). */
export function needsHeaderFix(m: { subject: string; from: { name: string | null } }): boolean {
  return hasUndecodedWords(m.subject) || (m.from.name !== null && hasUndecodedWords(m.from.name));
}

export function authPassed(auth: AuthResults): boolean {
  return auth.spf === 'pass' && auth.dkim === 'pass' && auth.dmarc === 'pass';
}
