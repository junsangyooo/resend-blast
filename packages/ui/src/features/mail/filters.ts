import type { AddressCount, Folder, ListMessagesQuery, MailboxSummary, SavedFilter } from '@email-blast/api';
import { FOLDERS } from '@email-blast/api';
import type { MailFolder } from '../../lib/routes';

/** Received-at filter: everything, one address, or the catch-all addresses not registered in settings. */
export type AddressFilter = { kind: 'all' } | { kind: 'address'; address: string } | { kind: 'other' };

/** The sidebar scope: kept when moving between folders. */
export interface MailFilters {
  domain: string | null;
  address: AddressFilter;
}

/** Conditions from the list header (search, chips) and the advanced search panel. Dropped when the folder changes. */
export interface SearchFilters {
  q: string;
  /** Sender address or domain contains this text. */
  from: string;
  /** YYYY-MM-DD (inclusive) or ''. */
  since: string;
  until: string;
  labelId: string | null;
  unread: boolean;
  attachments: boolean;
  unreplied: boolean;
  /** SPF/DKIM/DMARC failed ("suspected spam"). */
  authFailed: boolean;
  /** Replies to one bulk send (from the send history screen). */
  sendId: string | null;
}

export const NO_SEARCH: SearchFilters = {
  q: '',
  from: '',
  since: '',
  until: '',
  labelId: null,
  unread: false,
  attachments: false,
  unreplied: false,
  authFailed: false,
  sendId: null,
};

export type ChipKey = 'unread' | 'attachments' | 'unreplied';
export const CHIP_KEYS: readonly ChipKey[] = ['unread', 'attachments', 'unreplied'];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: string | null | undefined) => (v && DAY.test(v) ? v : '');
const flag = (v: string | null) => v === '1';

/** URL query → sidebar scope: `?domain=example.com&address=help@example.com` or `?others=1`. */
export function readFilters(params: URLSearchParams): MailFilters {
  const address = params.get('address');
  return {
    domain: params.get('domain') || null,
    address: address ? { kind: 'address', address } : params.get('others') === '1' ? { kind: 'other' } : { kind: 'all' },
  };
}

/** URL query → search conditions (`?q=&from=&since=&until=&label=&sendId=&unread=1…`). Malformed dates are ignored. */
export function readSearch(params: URLSearchParams): SearchFilters {
  return {
    q: params.get('q') ?? '',
    from: params.get('from') ?? '',
    since: day(params.get('since')),
    until: day(params.get('until')),
    labelId: params.get('label') || null,
    unread: flag(params.get('unread')),
    attachments: flag(params.get('attachments')),
    unreplied: flag(params.get('unreplied')),
    authFailed: flag(params.get('authFailed')),
    sendId: params.get('sendId') || null,
  };
}

/** Scope and search → URL query ('' when nothing is set). */
export function filterSearch(f: MailFilters, s: SearchFilters = NO_SEARCH): string {
  const p = new URLSearchParams();
  if (f.domain) p.set('domain', f.domain);
  if (f.address.kind === 'address') p.set('address', f.address.address);
  if (f.address.kind === 'other') p.set('others', '1');
  if (s.q.trim()) p.set('q', s.q.trim());
  if (s.from.trim()) p.set('from', s.from.trim());
  if (s.since) p.set('since', s.since);
  if (s.until) p.set('until', s.until);
  if (s.labelId) p.set('label', s.labelId);
  if (s.sendId) p.set('sendId', s.sendId);
  for (const k of [...CHIP_KEYS, 'authFailed'] as const) if (s[k]) p.set(k, '1');
  const out = p.toString();
  return out ? `?${out}` : '';
}

/** Folders with a message list on the Worker (drafts live in the compose feature). */
export function listFolder(folder: MailFolder): Folder | null {
  return folder === 'drafts' ? null : folder;
}

export function listQuery(folder: Folder, f: MailFilters, s: SearchFilters): ListMessagesQuery {
  return {
    folder,
    domain: f.domain ?? undefined,
    address: f.address.kind === 'address' ? f.address.address : undefined,
    otherAddresses: f.address.kind === 'other' || undefined,
    unread: s.unread || undefined,
    attachments: s.attachments || undefined,
    unreplied: s.unreplied || undefined,
    authFailed: s.authFailed || undefined,
    labelId: s.labelId ?? undefined,
    sendId: s.sendId ?? undefined,
    from: s.from.trim() || undefined,
    since: s.since || undefined,
    until: s.until || undefined,
    q: s.q.trim() || undefined,
  };
}

/**
 * Conditions in effect, each once (a date range is one; the attachments chip and panel box are the same condition).
 * The filter button and the '{n} conditions on' line both show this number.
 */
export function conditionCount(s: SearchFilters): number {
  return [s.q.trim(), s.from.trim(), s.since || s.until, s.labelId, s.unread, s.attachments, s.unreplied, s.authFailed, s.sendId].filter(Boolean).length;
}

/** The saved filter the screen shows right now (same folder, scope and conditions), if any. */
export function openSavedFilter(saved: readonly SavedFilter[], folder: Folder, f: MailFilters, s: SearchFilters): SavedFilter | null {
  const here = filterSearch(f, s);
  if (!here) return null;
  return saved.find((x) => {
    const target = openSaved(x.query);
    return target.folder === folder && target.search === here;
  }) ?? null;
}

export function hasSearch(s: SearchFilters): boolean {
  return filterSearch({ domain: null, address: { kind: 'all' } }, s) !== '';
}

export function isFiltered(f: MailFilters, s: SearchFilters): boolean {
  return Boolean(f.address.kind !== 'all' || f.domain || hasSearch(s));
}

/** What a saved filter stores: the folder and every set condition (settings accept text or true only). */
export function savedQuery(folder: Folder, f: MailFilters, s: SearchFilters): SavedFilter['query'] {
  const q = listQuery(folder, f, s);
  return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) as SavedFilter['query'];
}

/** A saved filter → where it opens (folder and URL query). */
export function openSaved(query: SavedFilter['query']): { folder: Folder; search: string } {
  const folder = query.folder && FOLDERS.includes(query.folder) ? query.folder : 'inbox';
  const scope: MailFilters = {
    domain: query.domain || null,
    address: query.address ? { kind: 'address', address: query.address } : query.otherAddresses ? { kind: 'other' } : { kind: 'all' },
  };
  const search: SearchFilters = {
    q: query.q ?? '',
    from: query.from ?? '',
    since: day(query.since),
    until: day(query.until),
    labelId: query.labelId || null,
    unread: query.unread === true,
    attachments: query.attachments === true,
    unreplied: query.unreplied === true,
    authFailed: query.authFailed === true,
    sendId: query.sendId || null,
  };
  return { folder, search: filterSearch(scope, search) };
}

export interface AddressGroups {
  /** Listed one by one in the sidebar. */
  shown: AddressCount[];
  /** Folded into "Other addresses". */
  others: AddressCount[];
  otherUnread: number;
}

/**
 * Sidebar addresses within the chosen domain. Once any address is registered, unregistered (catch-all)
 * ones fold into "Other addresses"; before that every address is listed.
 */
export function groupAddresses(mailbox: MailboxSummary | undefined, domain: string | null): AddressGroups {
  const addrs = (mailbox?.addresses ?? []).filter((a) => !domain || a.domain === domain);
  const anyKnown = addrs.some((a) => a.known);
  const shown = anyKnown ? addrs.filter((a) => a.known) : addrs;
  const others = anyKnown ? addrs.filter((a) => !a.known) : [];
  return { shown, others, otherUnread: others.reduce((n, a) => n + a.unread, 0) };
}

/** The domain category appears only with two or more connected domains. */
export function isMultiDomain(mailbox: MailboxSummary | undefined): boolean {
  return (mailbox?.domains.length ?? 0) >= 2;
}

/**
 * Local parts that two or more of these addresses share (`hello@` of a removed domain and of the current one):
 * those show as the full address, so two rows never read the same.
 */
export function sharedLocalParts(addresses: readonly { address: string; localPart: string }[]): Set<string> {
  const first = new Map<string, string>();
  const shared = new Set<string>();
  for (const a of addresses) {
    const seen = first.get(a.localPart);
    if (seen === undefined) first.set(a.localPart, a.address);
    else if (seen !== a.address) shared.add(a.localPart);
  }
  return shared;
}

/** `help@` inside one domain; the full address when several domains are shown together. */
export function addressLabel(a: { address: string; localPart: string }, fullAddress: boolean): string {
  return fullAddress ? a.address : `${a.localPart}@`;
}

/**
 * Addresses of several domains shown together, grouped under their domain (the sidebar shows `help@` under a
 * domain heading, so a long address never hides its domain behind an ellipsis). Order of first appearance.
 */
export function byDomain<T extends { domain: string }>(addresses: T[]): { domain: string; addresses: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const a of addresses) groups.set(a.domain, [...(groups.get(a.domain) ?? []), a]);
  return [...groups].map(([domain, list]) => ({ domain, addresses: list }));
}
