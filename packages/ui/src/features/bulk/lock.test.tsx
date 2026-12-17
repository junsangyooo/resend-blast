import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { CloudflareLimit, Limits, ListSummary, SendPreview, SenderOption, Settings, TemplateSummary } from '@email-blast/api';
import { ToastProvider } from '../../components/ui';
import { I18nProvider } from '../../lib/i18n';
import { click, render } from '../../test/render';
import { MailboxProvider } from '../mail/mailbox';
import { Composer } from './Composer';
import { ConfirmSend } from './ConfirmSend';
import type { BulkForm, PlanLock } from './form';

/** Bulk send lock on Cloudflare (B1): Workers Free and a plan never read keep Send disabled; a paid plan sends. */

const limit = (recipientMode: CloudflareLimit['recipientMode']): CloudflareLimit => ({
  daily: 100,
  quota: { unit: 'day', value: 100 },
  sent: 0,
  resetsAt: null,
  recipientMode,
  fetchedAt: '2026-12-17T00:00:00.000Z',
});
const settings = (cloudflareLimit: CloudflareLimit | null) =>
  ({
    workspace: { name: 'w', timezone: 'Asia/Seoul', language: 'ko' },
    sending: { mode: 'cloudflare', cloudflareCap: 50, cloudflareLimit, defaultFrom: 'news@example.com', defaultFromName: 'Example News' },
  }) as unknown as Settings;
const senders: SenderOption[] = [{ address: 'news@example.com', name: 'Example News', domain: 'example.com', canSend: true }];
const templates = [{ id: 't1', name: 'Welcome', subject: 'Hi' }] as TemplateSummary[];
const lists = [{ id: 'l1', name: 'Customers', memberCount: 1, updatedAt: '2026-12-01T00:00:00Z' }] as ListSummary[];
const form: BulkForm = {
  templateId: 't1',
  purpose: 'notice',
  name: '',
  listIds: ['l1'],
  excludeListIds: [],
  excludeText: '',
  skipPrior: true,
  from: 'news@example.com',
  fromName: 'Example News',
  replyTo: '',
  transactional: true,
  when: 'now',
  date: '2026-12-18',
  time: '09:00',
  timezone: 'Asia/Seoul',
};
const limits: Limits = { mode: 'cloudflare', bars: [], cap: 50, rates: { bounce: 0, complaint: 0, sample: 0, tracked: false } };
const preview = (warnings: SendPreview['warnings'] = []): SendPreview => ({
  total: 1,
  willSend: 1,
  skipped: { suppressed: 0, duplicate: 0, invalid: 0, prior: 0, overCap: 0 },
  remainingToday: 50,
  mode: 'cloudflare',
  warnings,
  alreadyReceived: 0,
  flagged: [],
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let calls: string[];
let previewAnswer: SendPreview;
let startAnswer: () => Response;

beforeEach(() => {
  localStorage.setItem('eb.lang', 'ko');
  calls = [];
  previewAnswer = preview();
  startAnswer = () => json(201, { id: 's1' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/api/limits' || path === '/host/limits/refresh') return json(200, limits);
      if (path === '/api/sends/preview') return json(200, previewAnswer);
      if (path === '/api/sends') return startAnswer();
      if (path === '/api/templates/t1') return json(200, { id: 't1', name: 'Welcome', subject: 'Hi', html: '<p>Hi</p>', text: '' });
      return json(404, { error: { code: 'not_found', message: 'Not found' } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/** The recipients preview waits half a second after the last change. */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 650)));
const count = (call: string) => calls.filter((c) => c === call).length;
const buttonIn = (root: ParentNode, text: RegExp | string) =>
  [...root.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? ''))) ?? null;

function wrap(ui: ReactNode) {
  return (
    <I18nProvider>
      <ToastProvider>
        <MemoryRouter>
          <MailboxProvider>{ui}</MailboxProvider>
        </MemoryRouter>
      </ToastProvider>
    </I18nProvider>
  );
}

async function composer(cloudflareLimit: CloudflareLimit | null) {
  const stale = vi.fn();
  const r = await render(wrap(<Composer settings={settings(cloudflareLimit)} senders={senders} templates={templates} lists={lists} initial={form} onSettingsStale={stale} />));
  await settle();
  const summary = r.host.querySelector('aside[aria-label="요약"]')!;
  return { ...r, stale, summary, send: () => buttonIn(summary, /보내기/) };
}

describe('bulk send lock on Cloudflare', () => {
  it('locks Send while the plan was never read, and "한도 새로고침" reads the limits, the settings and the count again', async () => {
    const c = await composer(null);
    expect(c.summary.textContent).toContain('1명');
    expect(c.send()?.disabled).toBe(true);
    expect(c.summary.textContent).toContain('한도 확인 필요');
    const refresh = buttonIn(c.summary, '한도 새로고침');
    expect(refresh).not.toBeNull();

    const before = { host: count('POST /host/limits/refresh'), preview: count('POST /api/sends/preview'), stale: c.stale.mock.calls.length };
    await click(refresh!);
    await settle();
    expect(count('POST /host/limits/refresh')).toBe(before.host + 1);
    expect(c.stale.mock.calls.length).toBe(before.stale + 1);
    expect(count('POST /api/sends/preview')).toBe(before.preview + 1);

    // The settings come back with a paid plan: Send unlocks.
    await c.rerender(wrap(<Composer settings={settings(limit('arbitrary'))} senders={senders} templates={templates} lists={lists} initial={form} onSettingsStale={c.stale} />));
    expect(c.send()?.disabled).toBe(false);
    expect(c.summary.textContent).not.toContain('한도 확인 필요');
  });

  it('a limit read without a recipient mode is still unknown', async () => {
    const c = await composer(limit(null));
    expect(c.send()?.disabled).toBe(true);
    expect(c.summary.textContent).toContain('한도 확인 필요');
  });

  it('locks Send on Workers Free with the plan reason and the sending settings link', async () => {
    previewAnswer = preview(['cf_paid_required']);
    const c = await composer(limit('verified_only'));
    expect(c.send()?.disabled).toBe(true);
    expect(c.summary.textContent).toContain('Workers 유료 요금제 또는 Resend 필요');
    expect(c.summary.querySelector('a[href="/settings/sending"]')).not.toBeNull();
    expect(buttonIn(c.summary, '한도 새로고침')).toBeNull();
  });

  it('sends on a paid plan: Send opens the confirm step, whose Send is enabled', async () => {
    const c = await composer(limit('arbitrary'));
    expect(c.summary.textContent).not.toContain('한도 확인 필요');
    const send = c.send()!;
    expect(send.disabled).toBe(false);
    await click(send);
    await settle();
    const dialog = document.querySelector('dialog')!;
    expect(dialog).not.toBeNull();
    expect(buttonIn(dialog, '1명에게 보내기')?.disabled).toBe(false);
  });
});

describe('confirm step lock', () => {
  async function confirm(lock: PlanLock | null) {
    const refreshLimits = vi.fn();
    const refused = vi.fn();
    const r = await render(
      wrap(
        <ConfirmSend
          open
          onClose={() => undefined}
          form={form}
          preview={preview()}
          template={templates[0]}
          content={undefined}
          lists={lists}
          at={null}
          scheduleLabel={(at) => at}
          lock={lock}
          refreshing={false}
          onRefreshLimits={refreshLimits}
          onPlanRefused={refused}
          onStarted={() => undefined}
        />,
      ),
    );
    const dialog = document.querySelector('dialog')!;
    return { ...r, dialog, refreshLimits, refused, send: () => buttonIn(dialog, '1명에게 보내기') };
  }

  it('keeps Send disabled with the reason for either lock', async () => {
    const unknown = await confirm('limits_unknown');
    expect(unknown.send()?.disabled).toBe(true);
    expect(unknown.dialog.textContent).toContain('한도 확인 필요');
    await click(buttonIn(unknown.dialog, '한도 새로고침')!);
    expect(unknown.refreshLimits).toHaveBeenCalledOnce();
    await unknown.unmount();

    const free = await confirm('plan');
    expect(free.send()?.disabled).toBe(true);
    expect(free.dialog.textContent).toContain('Workers 유료 요금제 또는 Resend 필요');
  });

  it("names the Worker's plan refusal and reads the settings again", async () => {
    startAnswer = () => json(409, { error: { code: 'not_configured', message: 'limits not read', alert: 'cloudflare_limits_unknown' } });
    const c = await confirm(null);
    await click(c.send()!);
    expect(c.dialog.querySelector('[role="alert"]')?.textContent).toBe('발송 실패 · Cloudflare 한도 확인 필요');
    expect(c.refused).toHaveBeenCalledOnce();
  });
});
