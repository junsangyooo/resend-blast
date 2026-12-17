/**
 * SPF (RFC 7208) for the Resend DNS setup (resend-dns.ts): a name may hold one SPF record only, so when the
 * zone already has one where Resend wants its own, the app suggests the two merged. It never writes the merge:
 * the person pastes it over their record by hand.
 */

import { txtValue } from '@email-blast/cloudflare';

/** An SPF record's value (quoted character strings are read as one value). */
export const isSpf = (value: string): boolean => /^v=spf1(\s|$)/i.test(txtValue(value));

interface Term {
  /** As written, without a '+' qualifier (the default). */
  text: string;
  qualifier: '' | '-' | '~' | '?';
  /** Mechanism or modifier name, lower case: include, a, mx, ip4, all, redirect… */
  name: string;
  /** What follows the name (':domain', '/24', '=domain'), lower case. */
  arg: string;
  modifier: boolean;
}

// RFC 7208 §12 (ABNF), loosely for the domain part: macros and any label characters are allowed there.
const DOMAIN_SPEC = String.raw`[^\s/:=]+`;
const CIDR4 = String.raw`/(?:3[0-2]|[12]?\d)`;
const CIDR6 = String.raw`//(?:12[0-8]|1[01]\d|[1-9]?\d)`;
const IP4 = String.raw`(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)`;
const MECHANISM: Record<string, RegExp> = {
  all: /^$/,
  include: new RegExp(`^:${DOMAIN_SPEC}$`),
  exists: new RegExp(`^:${DOMAIN_SPEC}$`),
  a: new RegExp(`^(?::${DOMAIN_SPEC})?(?:${CIDR4})?(?:${CIDR6})?$`),
  mx: new RegExp(`^(?::${DOMAIN_SPEC})?(?:${CIDR4})?(?:${CIDR6})?$`),
  ptr: new RegExp(`^(?::${DOMAIN_SPEC})?$`),
  ip4: new RegExp(`^:${IP4}(?:${CIDR4})?$`),
  ip6: new RegExp(String.raw`^:[0-9a-f:.]*:[0-9a-f:.]*(?:/(?:12[0-8]|1[01]\d|[1-9]?\d))?$`),
};

/** The terms after `v=spf1`; null when any term is not valid SPF (then nothing is merged into it). */
function parse(value: string): Term[] | null {
  const terms: Term[] = [];
  for (const raw of txtValue(value).trim().split(/\s+/).slice(1)) {
    const mod = raw.match(/^([a-z][a-z0-9_.-]*)=(.*)$/i);
    if (mod) {
      terms.push({ text: raw, qualifier: '', name: mod[1]!.toLowerCase(), arg: `=${mod[2]!.toLowerCase()}`, modifier: true });
      continue;
    }
    const m = raw.match(/^([+\-~?]?)([a-z][a-z0-9]*)(.*)$/i);
    if (!m) return null;
    const name = m[2]!.toLowerCase();
    const arg = m[3]!.toLowerCase();
    if (!MECHANISM[name]?.test(arg)) return null;
    const qualifier = (m[1] === '+' ? '' : m[1]) as Term['qualifier'];
    terms.push({ text: `${qualifier}${m[2]}${m[3]}`, qualifier, name, arg, modifier: false });
  }
  return terms;
}

const key = (t: Term) => `${t.qualifier}${t.name}${t.arg}`;
const domainOf = (t: Term) => t.arg.replace(/^:/, '').replace(/\.$/, '');

/** Terms that cost a DNS lookup at the receiver (RFC 7208 §4.6.4: at most 10 in all). */
const LOOKUP = new Set(['include', 'a', 'mx', 'ptr', 'exists', 'redirect']);
export const SPF_LOOKUP_LIMIT = 10;

/**
 * The existing SPF with Resend's mechanisms added: the existing ones first, then Resend's that are missing, then
 * the existing `all` (its qualifier kept) and modifiers. 'present' when the existing record already has every
 * mechanism Resend asks for (merged before, by hand). null when a merge is not safe to suggest (merged by hand):
 *  - a term that is not valid SPF, on either side (a bare IP, a typo: what the sender meant is unknown);
 *  - a mechanism after `all`, or `all` twice (the record does not do what it reads like today);
 *  - an existing `+all` (or bare `all`): every server may send as the domain; adding Resend changes nothing;
 *  - a `redirect=` on either side (the record's result comes from elsewhere);
 *  - the existing record already includes a domain Resend includes, while other mechanisms are missing;
 *  - more than 10 lookups after the merge. Only the record's own terms are counted: the lookups inside each
 *    include are not known without querying DNS, so a merge under 10 here can still go over at the receiver.
 */
export function mergeSpf(existing: string, resend: string): { value: string } | 'present' | null {
  if (!isSpf(existing) || !isSpf(resend)) return null;
  const ex = parse(existing);
  const rs = parse(resend);
  if (!ex || !rs) return null;
  for (const terms of [ex, rs]) {
    const mechanisms = terms.filter((t) => !t.modifier);
    const at = mechanisms.findIndex((t) => t.name === 'all');
    if (at !== -1 && at !== mechanisms.length - 1) return null;
  }
  if (ex.some((t) => !t.modifier && t.name === 'all' && t.qualifier === '')) return null;
  if ([...ex, ...rs].some((t) => t.modifier && t.name === 'redirect')) return null;

  const wanted = rs.filter((t) => !t.modifier && t.name !== 'all');
  const missing = wanted.filter((t) => !ex.some((e) => key(e) === key(t)));
  if (!missing.length) return 'present';
  const included = new Set(ex.filter((t) => t.name === 'include').map(domainOf));
  if (wanted.some((t) => t.name === 'include' && included.has(domainOf(t)))) return null;

  const mechanisms = ex.filter((t) => !t.modifier && t.name !== 'all');
  const all = ex.filter((t) => !t.modifier && t.name === 'all');
  const modifiers = ex.filter((t) => t.modifier);
  const merged = [...mechanisms, ...missing, ...all, ...modifiers];
  if (merged.filter((t) => LOOKUP.has(t.name)).length > SPF_LOOKUP_LIMIT) return null;
  return { value: ['v=spf1', ...merged.map((t) => t.text)].join(' ') };
}
