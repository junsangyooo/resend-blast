import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { ListMember, ListSummary, Suppression } from '@email-blast/api';
import { ToastProvider } from '../../components/ui';
import { I18nProvider } from '../../lib/i18n';
import { click, flush, render } from '../../test/render';
import { ImportDialog } from './ImportDialog';
import { ListDetail } from './ListDetail';

const list: ListSummary = { id: 'l1', name: 'Workshop', memberCount: 4, updatedAt: '2026-12-17T00:00:00Z' };
const member = (email: string): ListMember => ({ email, name: null, fields: {}, addedAt: '2026-12-17T00:00:00Z' });
const suppression = (email: string, reason: Suppression['reason']): Suppression => ({ email, reason, source: 'app', createdAt: '2026-12-17T00:00:00Z' });

/** Suppressed addresses on the fake Worker. */
const SUPPRESSED = [suppression('b@example.com', 'unsubscribe'), suppression('d@example.com', 'complaint')];

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let lookupFails: boolean;
let batchFails: boolean;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  localStorage.setItem('eb.lang', 'en');
  calls = [];
  lookupFails = false;
  batchFails = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      const method = init?.method ?? 'GET';
      calls.push({ method, url: String(url), body });
      const u = new URL(String(url), 'http://app.test');
      if (u.pathname === '/api/lists') return json(200, [list]);
      if (u.pathname === '/api/lists/l1/members') {
        // Page 1: a, b · page 2: c, d · a search for "d" finds d only.
        if (u.searchParams.get('q') === 'd') return json(200, { items: [member('d@example.com')], nextCursor: null });
        return u.searchParams.get('cursor')
          ? json(200, { items: [member('c@example.com'), member('D@Example.com')], nextCursor: null })
          : json(200, { items: [member('a@example.com'), member('b@example.com')], nextCursor: 'p2' });
      }
      if (u.pathname === '/api/suppressions/lookup') {
        if (lookupFails) return json(500, { error: { code: 'internal', message: 'boom' } });
        return json(200, SUPPRESSED.filter((s) => (body as { emails: string[] }).emails.includes(s.email)));
      }
      if (u.pathname === '/api/suppressions/batch') {
        if (batchFails) return json(400, { error: { code: 'invalid', message: 'emails[1] is not an email address' } });
        const emails = (body as { emails: string[] }).emails;
        return json(200, { received: emails.length, added: emails.length });
      }
      return json(404, { error: { code: 'not_found', message: 'Not found' } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const wrap = (ui: ReactNode) => (
  <I18nProvider>
    <ToastProvider>
      <MemoryRouter>{ui}</MemoryRouter>
    </ToastProvider>
  </I18nProvider>
);
const button = (name: string, root: ParentNode = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;
const lookups = () => calls.filter((c) => c.url === '/api/suppressions/lookup').map((c) => (c.body as { emails: string[] }).emails);
/** The badge text next to each shown member address. */
const badges = (host: HTMLElement) =>
  [...host.querySelectorAll('tbody tr')].map((tr) => {
    const cell = tr.querySelectorAll('td')[1]!;
    return [cell.querySelector('span[title]')?.textContent, cell.querySelector('[title^="On the suppression list"]')?.textContent ?? null];
  });

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('ListDetail suppression badges', () => {
  it('looks up the loaded members in one call and again with every loaded page after "Load more"', async () => {
    const r = await render(wrap(<ListDetail id="l1" />));
    await flush();
    expect(lookups()).toEqual([['a@example.com', 'b@example.com']]);
    expect(badges(r.host)).toEqual([
      ['a@example.com', null],
      ['b@example.com', 'Unsubscribed'],
    ]);
    // No paging through every suppression any more.
    expect(calls.some((c) => c.url.startsWith('/api/suppressions?') || c.url === '/api/suppressions')).toBe(false);

    await click(button('Load more')!);
    await flush();
    expect(lookups()[1]).toEqual(['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']);
    expect(badges(r.host)).toEqual([
      ['a@example.com', null],
      ['b@example.com', 'Unsubscribed'],
      ['c@example.com', null],
      ['D@Example.com', 'Unsubscribed'],
    ]);
    await r.unmount();
  });

  it('looks up again for a new search', async () => {
    const r = await render(wrap(<ListDetail id="l1" />));
    await flush();
    await type(r.host.querySelector('input[type="search"]')!, 'd');
    await act(() => new Promise((ok) => setTimeout(ok, 350)));
    await flush();
    expect(lookups().at(-1)).toEqual(['d@example.com']);
    expect(badges(r.host)).toEqual([['d@example.com', 'Unsubscribed']]);
    await r.unmount();
  });

  it('a failed lookup only hides the badges', async () => {
    lookupFails = true;
    const r = await render(wrap(<ListDetail id="l1" />));
    await flush();
    expect(lookups()).toHaveLength(1);
    expect(badges(r.host)).toEqual([
      ['a@example.com', null],
      ['b@example.com', null],
    ]);
    expect(r.host.querySelector('[role="alert"]')).toBeNull();
    await r.unmount();
  });
});

describe('ImportDialog into suppressions', () => {
  async function open() {
    const changed = vi.fn();
    const closed = vi.fn();
    const r = await render(wrap(<ImportDialog open target={{ kind: 'suppressions', onChanged: changed }} onClose={closed} />));
    const dialog = document.querySelector('dialog')!;
    await click([...dialog.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'Paste')!);
    await type(dialog.querySelector('textarea')!, 'kim@example.com\nLee <lee@example.com>\nnot-an-address');
    return { ...r, dialog, changed, closed };
  }

  it('adds the addresses in one batch call as unsubscribed', async () => {
    const d = await open();
    await click(button('Add 2 to suppressions', d.dialog)!);
    await flush();
    expect(calls.filter((c) => c.url.startsWith('/api/suppressions'))).toEqual([
      { method: 'POST', url: '/api/suppressions/batch', body: { emails: ['kim@example.com', 'lee@example.com'], reason: 'unsubscribe' } },
    ]);
    expect(d.changed).toHaveBeenCalledTimes(1);
    expect(d.closed).toHaveBeenCalled();
    await d.unmount();
  });

  it('a refused call stops with the rest to retry', async () => {
    batchFails = true;
    const d = await open();
    await click(button('Add 2 to suppressions', d.dialog)!);
    await flush();
    expect(d.dialog.querySelector('[role="alert"]')?.textContent).toContain('Import failed');
    expect(d.changed).not.toHaveBeenCalled();
    expect(d.closed).not.toHaveBeenCalled();
    batchFails = false;
    await click(button('Retry the other 2', d.dialog)!);
    await flush();
    expect(calls.filter((c) => c.url === '/api/suppressions/batch')).toHaveLength(2);
    expect(d.changed).toHaveBeenCalledTimes(1);
    expect(d.closed).toHaveBeenCalled();
    await d.unmount();
  });
});
