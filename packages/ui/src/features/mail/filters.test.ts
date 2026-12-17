import { describe, expect, it } from 'vitest';
import type { MailboxSummary } from '@email-blast/api';
import { NO_SEARCH, addressLabel, conditionCount, byDomain, filterSearch, groupAddresses, isFiltered, isMultiDomain, listFolder, listQuery, openSaved, openSavedFilter, readFilters, readSearch, savedQuery, sharedLocalParts, type SearchFilters } from './filters';

const addr = (address: string, known: boolean, unread = 1) => {
  const [localPart, domain] = address.split('@');
  return { address, domain, localPart, known, total: unread, unread };
};

const mailbox = (addresses: ReturnType<typeof addr>[], domains = ['example.com']): MailboxSummary => ({
  workspace: { name: null },
  domains: domains.map((domain) => ({ domain, status: 'active', total: 1, unread: 1 })),
  addresses,
  folders: { inbox: { total: 1, unread: 1 }, sent: { total: 0, unread: 0 }, archive: { total: 0, unread: 0 }, trash: { total: 0, unread: 0 } },
});

describe('filters in the URL', () => {
  it('round-trips domain, address and other addresses', () => {
    for (const f of [
      { domain: null, address: { kind: 'all' as const } },
      { domain: 'example.net', address: { kind: 'all' as const } },
      { domain: 'example.com', address: { kind: 'address' as const, address: 'help@example.com' } },
      { domain: null, address: { kind: 'other' as const } },
    ]) {
      expect(readFilters(new URLSearchParams(filterSearch(f)))).toEqual(f);
    }
    expect(filterSearch({ domain: null, address: { kind: 'all' } })).toBe('');
    expect(filterSearch({ domain: 'example.com', address: { kind: 'address', address: 'help@example.com' } })).toBe('?domain=example.com&address=help%40example.com');
  });
});

describe('search conditions in the URL', () => {
  const full: SearchFilters = {
    q: 'invoice',
    from: 'example.net',
    since: '2026-12-01',
    until: '2026-12-15',
    labelId: 'lbl-1',
    unread: true,
    attachments: true,
    unreplied: false,
    authFailed: true,
    sendId: 'send-1',
  };
  it('round-trips every condition next to the scope', () => {
    const scope = { domain: 'example.com', address: { kind: 'address' as const, address: 'help@example.com' } };
    const params = new URLSearchParams(filterSearch(scope, full));
    expect(readFilters(params)).toEqual(scope);
    expect(readSearch(params)).toEqual(full);
    expect(readSearch(new URLSearchParams(filterSearch(scope)))).toEqual(NO_SEARCH);
  });
  it('drops malformed dates and trims text', () => {
    const s = readSearch(new URLSearchParams('since=12/01/2026&until=2026-12-15&from=&q='));
    expect(s.since).toBe('');
    expect(s.until).toBe('2026-12-15');
    expect(filterSearch({ domain: null, address: { kind: 'all' } }, { ...NO_SEARCH, q: '  hi  ' })).toBe('?q=hi');
  });
  it('counts each condition in effect once (the filter button and the summary line agree)', () => {
    expect(conditionCount(NO_SEARCH)).toBe(0);
    // A date range is one condition; attachments is one condition whether set by the chip or the panel.
    expect(conditionCount({ ...NO_SEARCH, since: '2026-12-01', until: '2026-12-15', attachments: true })).toBe(2);
    expect(conditionCount({ ...NO_SEARCH, unread: true, labelId: 'lbl-1' })).toBe(2);
    expect(conditionCount({ ...NO_SEARCH, q: '  ', from: ' ' })).toBe(0);
    expect(conditionCount({ ...NO_SEARCH, q: 'x', sendId: 's1', unreplied: true, authFailed: true })).toBe(4);
  });
});

describe('saved filters', () => {
  it('round-trips folder, scope and conditions through settings', () => {
    const scope = { domain: 'example.com', address: { kind: 'other' as const } };
    const s: SearchFilters = { ...NO_SEARCH, q: 'refund', from: 'example.org', since: '2026-11-01', labelId: 'lbl-2', unreplied: true, sendId: 'send-9' };
    const stored = savedQuery('archive', scope, s);
    // Only set values are stored: settings accept text or true, nothing else.
    expect(stored).toEqual({ folder: 'archive', domain: 'example.com', otherAddresses: true, unreplied: true, labelId: 'lbl-2', sendId: 'send-9', from: 'example.org', since: '2026-11-01', q: 'refund' });
    expect(Object.values(stored).every((v) => typeof v === 'string' || v === true)).toBe(true);
    // JSON round trip, as PATCH /settings stores it.
    const opened = openSaved(JSON.parse(JSON.stringify(stored)));
    expect(opened.folder).toBe('archive');
    const params = new URLSearchParams(opened.search);
    expect(readFilters(params)).toEqual(scope);
    expect(readSearch(params)).toEqual(s);
  });
  it('finds the saved filter on screen by folder, scope and conditions', () => {
    const scope = { domain: null, address: { kind: 'all' as const } };
    const unread = { id: 'f1', name: '안 읽은 문의', query: savedQuery('inbox', scope, { ...NO_SEARCH, unread: true, labelId: 'lbl-1' }) };
    const saved = [{ id: 'f0', name: 'other', query: { folder: 'inbox' as const, unreplied: true as const } }, unread];
    expect(openSavedFilter(saved, 'inbox', scope, { ...NO_SEARCH, labelId: 'lbl-1', unread: true })?.name).toBe('안 읽은 문의');
    expect(openSavedFilter(saved, 'archive', scope, { ...NO_SEARCH, labelId: 'lbl-1', unread: true })).toBeNull();
    expect(openSavedFilter(saved, 'inbox', scope, { ...NO_SEARCH, unread: true })).toBeNull();
    expect(openSavedFilter([{ id: 'f2', name: 'all', query: {} }], 'inbox', scope, NO_SEARCH)).toBeNull();
  });
  it('opens an unknown or missing folder as the inbox', () => {
    expect(openSaved({}).folder).toBe('inbox');
    expect(openSaved({ folder: 'drafts' as never }).folder).toBe('inbox');
    expect(openSaved({}).search).toBe('');
  });
});

describe('listQuery', () => {
  it('maps scope and conditions to the API query, leaving unset ones out', () => {
    expect(listQuery('inbox', { domain: 'example.com', address: { kind: 'other' } }, { ...NO_SEARCH, unread: true, q: 'invoice' })).toEqual({
      folder: 'inbox',
      domain: 'example.com',
      address: undefined,
      otherAddresses: true,
      unread: true,
      attachments: undefined,
      unreplied: undefined,
      authFailed: undefined,
      labelId: undefined,
      sendId: undefined,
      from: undefined,
      since: undefined,
      until: undefined,
      q: 'invoice',
    });
  });
  it('drafts have no Worker list', () => {
    expect(listFolder('drafts')).toBeNull();
    expect(listFolder('trash')).toBe('trash');
  });
  it('knows when the list is filtered', () => {
    expect(isFiltered({ domain: null, address: { kind: 'all' } }, NO_SEARCH)).toBe(false);
    expect(isFiltered({ domain: null, address: { kind: 'all' } }, { ...NO_SEARCH, q: 'x' })).toBe(true);
    expect(isFiltered({ domain: null, address: { kind: 'all' } }, { ...NO_SEARCH, labelId: 'l' })).toBe(true);
    expect(isFiltered({ domain: null, address: { kind: 'all' } }, { ...NO_SEARCH, sendId: 's' })).toBe(true);
    expect(isFiltered({ domain: 'example.com', address: { kind: 'all' } }, NO_SEARCH)).toBe(true);
  });
});

describe('groupAddresses', () => {
  it('lists every address before any is registered', () => {
    const g = groupAddresses(mailbox([addr('a@example.com', false), addr('b@example.com', false)]), null);
    expect(g.shown.map((a) => a.address)).toEqual(['a@example.com', 'b@example.com']);
    expect(g.others).toEqual([]);
  });
  it('folds unregistered addresses into other addresses once one is registered', () => {
    const g = groupAddresses(mailbox([addr('help@example.com', true, 2), addr('x@example.com', false, 3), addr('y@example.com', false, 4)]), null);
    expect(g.shown.map((a) => a.address)).toEqual(['help@example.com']);
    expect(g.others.map((a) => a.address)).toEqual(['x@example.com', 'y@example.com']);
    expect(g.otherUnread).toBe(7);
  });
  it('narrows to the chosen domain', () => {
    const g = groupAddresses(mailbox([addr('a@example.com', false), addr('a@example.net', false)], ['example.com', 'example.net']), 'example.net');
    expect(g.shown.map((a) => a.address)).toEqual(['a@example.net']);
  });
  it('is empty before the mailbox loads', () => {
    expect(groupAddresses(undefined, null)).toEqual({ shown: [], others: [], otherUnread: 0 });
  });
});

describe('domains and labels', () => {
  it('shows the domain category only with two or more domains', () => {
    expect(isMultiDomain(mailbox([], ['example.com']))).toBe(false);
    expect(isMultiDomain(mailbox([], ['example.com', 'example.net']))).toBe(true);
    expect(isMultiDomain(undefined)).toBe(false);
  });
  it('labels addresses by local part inside one domain', () => {
    expect(addressLabel({ address: 'help@example.com', localPart: 'help' }, false)).toBe('help@');
    expect(addressLabel({ address: 'help@example.com', localPart: 'help' }, true)).toBe('help@example.com');
    expect(byDomain([{ domain: 'example.org', a: 1 }, { domain: 'example.net', a: 2 }, { domain: 'example.org', a: 3 }])).toEqual([
      { domain: 'example.org', addresses: [{ domain: 'example.org', a: 1 }, { domain: 'example.org', a: 3 }] },
      { domain: 'example.net', addresses: [{ domain: 'example.net', a: 2 }] },
    ]);
  });
});

describe('addresses that share a local part', () => {
  it('lists the local parts two addresses share (hello@ of a removed domain and of the current one)', () => {
    const list = [addr('hello@example.com', false), addr('hello@example.org', false), addr('help@example.com', false)];
    expect([...sharedLocalParts(list)]).toEqual(['hello']);
    expect(sharedLocalParts([addr('hello@example.com', false)]).size).toBe(0);
  });
});
