import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiHostState, Connections, Settings } from '@email-blast/api';
import { I18nProvider } from '../../../lib/i18n';
import { ToastProvider } from '../../../components/ui';
import { click, flush, render } from '../../../test/render';
import { SettingsProvider } from '../data';
import { AiConnect } from './Ai';
import { DiscordConnect } from './Chat';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const none = { connected: false, alert: null, checkedAt: null };

interface Fake {
  aiKeyInWorker?: boolean;
  local?: AiHostState | 'fail';
  approverId?: string | null;
}

function fakeHost(f: Fake) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const settings = {
    sending: { mode: 'none' },
    ai: { provider: 'anthropic', model: 'example-model' },
    notify: { discord: { channelId: '100000000000000001', approverId: f.approverId ?? null } },
  } as unknown as Settings;
  const connections: Connections = {
    resend: { ...none, domains: [] },
    ai: { ...none, connected: !!f.aiKeyInWorker, provider: 'anthropic', model: 'example-model' },
    telegram: { ...none, chatLinked: false, botName: null },
    discord: { ...none, connected: true, channelLinked: true },
    cloudflareSending: [],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://ui.test');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      sent.push({ method, path: url.pathname, body });
      const route = `${method} ${url.pathname}`;
      if (route === 'GET /api/settings') return json(settings);
      if (route === 'PATCH /api/settings') {
        settings.notify.discord.approverId = body.notify.discord.approverId;
        return json(settings);
      }
      if (route === 'GET /api/connections') return json(connections);
      if (route === 'GET /host/connections/ai') return f.local === 'fail' ? json({ error: { code: 'internal', message: 'x' } }, 500) : json(f.local);
      if (route === 'GET /host/ai/cli') return json([]);
      return json({ error: { code: 'not_found', message: 'x' } }, 404);
    }),
  );
  return sent;
}

async function open(node: ReactNode) {
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <SettingsProvider>{node}</SettingsProvider>
      </ToastProvider>
    </I18nProvider>,
  );
  await flush();
  await flush();
  return r.host;
}

const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('AI connection card', () => {
  it('the key was entered on another device: says this one has none, and "Enter AI key" opens the key form', async () => {
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ aiKeyInWorker: true, local: { via: null, provider: null, model: null, cli: null, keyOnDevice: false } });
    const host = await open(<AiConnect />);
    expect(host.textContent).toContain('No AI key on this device');
    await click(button(host, 'Enter AI key')!);
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
    expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('API key');
  });

  it("this device's own choice decides the mode; its key here means nothing is missing", async () => {
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ aiKeyInWorker: false, local: { via: 'cli', provider: 'openai', model: 'example-model', cli: 'codex', keyOnDevice: false } });
    const cli = await open(<AiConnect />);
    expect(cli.textContent).toContain('Local CLI');
    expect(cli.textContent).not.toContain('No AI key on this device');
    document.body.innerHTML = '';
    fakeHost({ aiKeyInWorker: true, local: { via: 'api', provider: 'anthropic', model: 'example-model', cli: null, keyOnDevice: true } });
    const api = await open(<AiConnect />);
    expect(api.textContent).not.toContain('No AI key on this device');
  });

  it('the host failing to answer is not "no key here"', async () => {
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ aiKeyInWorker: true, local: 'fail' });
    const host = await open(<AiConnect />);
    expect(host.textContent).not.toContain('No AI key on this device');
    expect(host.textContent).toContain('example-model');
  });
});

describe('Discord card', () => {
  it('without the Discord user id: approval buttons off, and the id can be saved without the bot token', async () => {
    localStorage.setItem('eb.lang', 'ko');
    const sent = fakeHost({ approverId: null });
    const host = await open(<DiscordConnect />);
    expect(host.textContent).toContain('승인 버튼 꺼짐 · Discord 사용자 ID 미입력');
    expect(host.textContent).toContain('Discord › 설정 › 고급 › 개발자 모드 · 내 프로필 우클릭 › ID 복사');
    const input = [...host.querySelectorAll<HTMLInputElement>('input')].at(-1)!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, '200000000000000001');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await click(button(host, 'ID 저장')!);
    await flush();
    expect(sent.find((r) => r.method === 'PATCH')?.body).toEqual({ notify: { discord: { approverId: '200000000000000001' } } });
    expect(host.textContent).toContain('승인 버튼 · 사용자 ID 200000000000000001');
  });
});
