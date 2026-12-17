import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLI_PROBLEMS, type AiHostState, type AppConfig, type CliProblem, type CliStatusView, type Connections, type Settings } from '@email-blast/api';
import { SessionCtx } from '../../../app/session';
import { I18nProvider } from '../../../lib/i18n';
import { ToastProvider } from '../../../components/ui';
import { act } from 'react';
import { click, flush, render } from '../../../test/render';
import { SettingsProvider } from '../data';
import { AiConnect, CLI_PROBLEM_KEY } from './Ai';
import { DiscordConnect, TelegramConnect } from './Chat';
import { discordInviteUrl } from './guides';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const none = { connected: false, alert: null, checkedAt: null };

interface Fake {
  aiKeyInWorker?: boolean;
  local?: AiHostState | 'fail';
  approverId?: string | null;
  telegram?: boolean;
  discord?: boolean;
  clis?: CliStatusView[];
  /** No AI connection in the workspace either (the form shows). */
  noAi?: boolean;
  /** The workspace model (null: a CLI on its default model). */
  aiModel?: string | null;
  /** Telegram / Discord Connect answers with this error. */
  connectFail?: { code: string; alert?: string; detail?: object; status?: number };
}

function fakeHost(f: Fake) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const settings = {
    sending: { mode: 'none' },
    ai: f.noAi ? { provider: null, model: null } : { provider: 'anthropic', model: f.aiModel === undefined ? 'example-model' : f.aiModel },
    notify: { discord: { channelId: '100000000000000001', approverId: f.approverId ?? null } },
  } as unknown as Settings;
  const connections: Connections = {
    resend: { ...none, domains: [] },
    ai: { ...none, connected: !!f.aiKeyInWorker, provider: 'anthropic', model: 'example-model' },
    telegram: { ...none, connected: f.telegram ?? false, chatLinked: false, botName: null },
    discord: { ...none, connected: f.discord ?? true, channelLinked: true },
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
      if (route === 'GET /host/ai/cli') return json(f.clis ?? []);
      if (route === 'GET /host/connections/discord') return json({ interactionsUrl: 'https://email-blast.example.workers.dev/hooks/discord' });
      if (route === 'PUT /host/connections/ai') return json({ ok: true });
      if ((route === 'PUT /host/connections/telegram' || route === 'PUT /host/connections/discord') && f.connectFail) {
        const { status = 400, ...error } = f.connectFail;
        return json({ error: { message: 'x', ...error } }, status);
      }
      return json({ error: { code: 'not_found', message: 'x' } }, 404);
    }),
  );
  return sent;
}

async function open(node: ReactNode, platform: AppConfig['platform'] = 'darwin', mode: AppConfig['mode'] = 'desktop') {
  const config = { mode, version: '0.0.0', configured: true, signedIn: true, auth: 'none', setupSaved: false, platform } as AppConfig;
  const r = await render(
    <I18nProvider>
      <ToastProvider>
        <SessionCtx.Provider value={{ config, reload: () => undefined }}>
          <SettingsProvider>{node}</SettingsProvider>
        </SessionCtx.Provider>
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
    expect(host.textContent).toContain('Discord › 사용자 설정 › 고급 › 개발자 모드 · 내 프로필 우클릭 › 사용자 ID 복사하기');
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

// ── Connection guides: every step, link and value to paste is on the screen ──────────────────────────────────────

/** Steps of the guide named `label`: each step's text, its link button (and whether it is on) and copy values. */
function guide(root: ParentNode, label: string) {
  const ol = root.querySelector(`ol[aria-label="${label}"]`);
  expect(ol, label).not.toBeNull();
  return [...ol!.querySelectorAll(':scope > li')].map((li) => ({
    text: li.querySelector('div > span')?.textContent ?? '',
    all: li.textContent ?? '',
    links: [...li.querySelectorAll('button')].filter((b) => !/^(Copy|복사)/.test(b.getAttribute('aria-label') ?? '')).map((b) => ({ name: b.textContent?.trim(), on: !b.disabled })),
    copies: [...li.querySelectorAll('code')].map((c) => c.textContent),
  }));
}

/** The screen's text outside its step lists: an instruction there would repeat a step. */
function outsideGuides(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  copy.querySelectorAll('ol[aria-label]').forEach((ol) => ol.remove());
  return copy.textContent ?? '';
}

/** A field's hint (Field renders it as the paragraph after the control), or null. */
function hintOf(root: ParentNode, label: string): string | null {
  const l = [...root.querySelectorAll('label')].find((x) => x.textContent === label);
  expect(l, label).toBeDefined();
  return l!.parentElement!.querySelector(':scope > p')?.textContent ?? null;
}

function opened() {
  const open = vi.fn();
  vi.stubGlobal('open', open);
  return open;
}

function typeInto(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('AI on the Linux server build', () => {
  const noLocal = { via: null, provider: null, model: null, cli: null, keyOnDevice: false } as const;

  it('offers no local CLI: one line in its place, and the API key path (ko and en)', async () => {
    for (const [lang, line, keyLabel] of [
      ['ko', '리눅스 서버판 · AI API 키 연결만 지원', 'API 키'],
      ['en', 'Linux server · AI API keys only', 'API key'],
    ] as const) {
      localStorage.setItem('eb.lang', lang);
      const sent = fakeHost({ aiKeyInWorker: false, noAi: true, local: noLocal });
      const host = await open(<AiConnect />, 'linux', 'server');
      expect(host.querySelector('[role="radiogroup"]')).toBeNull();
      expect(host.textContent).toContain(line);
      expect(host.textContent).not.toMatch(/CLI/);
      expect(hintOf(host, keyLabel)).toBeTruthy();
      expect(sent.some((r) => r.path === '/host/ai/cli')).toBe(false);
      document.body.innerHTML = '';
    }
  });

  it('a workspace on a desktop CLI: the server asks for an API key, not a CLI', async () => {
    localStorage.setItem('eb.lang', 'ko');
    fakeHost({ aiKeyInWorker: false, local: noLocal });
    const host = await open(<AiConnect />, 'linux', 'server');
    expect(host.textContent).toContain('리눅스 서버판 · AI API 키 연결만 지원');
    expect(button(host, 'CLI 선택')).toBeUndefined();
    await click(button(host, 'AI 키 입력')!);
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
    expect(hintOf(host, 'API 키')).toBeTruthy();
  });

  it('the desktop build still offers both', async () => {
    localStorage.setItem('eb.lang', 'ko');
    fakeHost({ aiKeyInWorker: false, noAi: true, local: noLocal });
    const host = await open(<AiConnect />, 'linux');
    expect(host.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(host.textContent).not.toContain('리눅스 서버판');
  });
});

describe('AI API key guide', () => {
  it("open the provider's API keys page, create a key, paste it here (the page follows the provider)", async () => {
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ aiKeyInWorker: false, noAi: true, local: { via: null, provider: null, model: null, cli: null, keyOnDevice: false } });
    const host = await open(<AiConnect />);
    const steps = guide(host, 'Get an API key');
    expect(steps.map((s) => s.text)).toEqual(['Open the Anthropic API keys page', 'Create a key and copy it', 'Paste it below, then Load models']);
    expect(steps[1].all).toContain('Needs prepaid credits; usage is deducted from them');
    expect(hintOf(host, 'API key')).toBe('Stored on this computer and in your Cloudflare account (for automatic AI)');
    const open_ = opened();
    await click(button(host, 'Open API keys')!);
    expect(open_).toHaveBeenLastCalledWith('https://platform.claude.com/keys/api-keys', '_blank', 'noopener');
    const select = host.querySelector('select')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'openai');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(guide(host, 'Get an API key')[0].text).toBe('Open the OpenAI API keys page');
    await click(button(host, 'Open API keys')!);
    expect(open_).toHaveBeenLastCalledWith('https://platform.openai.com/api-keys', '_blank', 'noopener');
  });
});

describe('Discord connected card', () => {
  it('shows the Interactions Endpoint URL any time later, with Copy and where it goes; no numbered one-step list', async () => {
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ discord: true, approverId: '100000000000000002' });
    const host = await open(<DiscordConnect />);
    await flush();
    const code = [...host.querySelectorAll('code')].find((c) => c.textContent === 'https://email-blast.example.workers.dev/hooks/discord');
    expect(code).toBeDefined();
    expect(code!.closest('ol')).toBeNull();
    expect(code!.parentElement!.querySelector('button')?.textContent?.trim()).toBe('Copy');
    expect(host.textContent).toContain('Interactions Endpoint URL (for approval buttons)');
    expect(host.textContent).toContain('Paste it into Developer Portal › General Information › Interactions Endpoint URL, then Save Changes. Without it, approval buttons do nothing.');
  });
});

describe('connect failures', () => {
  const TG = '123456789:' + 'A'.repeat(35);
  const DC = 'D'.repeat(24) + '.' + 'E'.repeat(6) + '.' + 'F'.repeat(38);
  async function telegramFails(fail: Fake['connectFail']) {
    fakeHost({ telegram: false, connectFail: fail });
    const host = await open(<TelegramConnect />);
    await act(async () => typeInto(host.querySelector<HTMLInputElement>('input')!, TG));
    await click(button(host, host.textContent!.includes('봇 토큰') ? '연결' : 'Connect')!);
    await flush();
    const line = host.querySelector('[role="alert"]')?.textContent ?? '';
    document.body.innerHTML = '';
    return line;
  }
  async function discordFails(fail: Fake['connectFail']) {
    fakeHost({ discord: false, connectFail: fail });
    const host = await open(<DiscordConnect />);
    const byLabel = (name: string) => {
      const l = [...host.querySelectorAll('label')].find((x) => x.textContent === name)!;
      return host.querySelector<HTMLInputElement>(`#${CSS.escape(l.htmlFor)}`)!;
    };
    await act(async () => typeInto(byLabel('Application ID'), '100000000000000001'));
    await act(async () => typeInto(byLabel(host.textContent!.includes('봇 토큰') ? '봇 토큰' : 'Bot token'), DC));
    await act(async () => typeInto(byLabel(host.textContent!.includes('채널 ID') ? '채널 ID' : 'Channel ID'), '100000000000000002'));
    await click([...host.querySelectorAll('button')].filter((b) => /^(연결|Connect)$/.test(b.textContent?.trim() ?? '')).at(-1)!);
    await flush();
    const line = host.querySelector('[role="alert"]')?.textContent ?? '';
    document.body.innerHTML = '';
    return line;
  }
  const refused = (chat: string, alert: string) => ({ code: 'invalid', alert, detail: { chat } });

  it('Telegram: each cause the host names has its own line and next step; never "disconnected" on a connect (ko and en)', async () => {
    localStorage.setItem('eb.lang', 'ko');
    expect(await telegramFails(refused('token_refused', 'telegram_disconnected'))).toBe('봇 토큰 거부 · BotFather 답장의 토큰 재복사');
    expect(await telegramFails(refused('not_bot', 'telegram_disconnected'))).toBe('봇 토큰 아님 · BotFather에서 받은 토큰 입력');
    // Another refusal the host does not name (webhook, provider error): the provider's refusal, not "끊김".
    expect(await telegramFails({ code: 'upstream', alert: 'telegram_disconnected', status: 502 })).toBe('Telegram 요청 거부 · 잠시 후 재시도');
    // Not a provider answer at all: the general cause.
    expect(await telegramFails({ code: 'upstream', alert: 'offline', status: 502 })).toContain('연결 실패 · ');
    expect(await telegramFails({ code: 'rate_limited', alert: 'telegram_disconnected', status: 429 })).toBe('연결 실패 · 요청 과다');
    localStorage.setItem('eb.lang', 'en');
    expect(await telegramFails(refused('token_refused', 'telegram_disconnected'))).toBe("Telegram refused the bot token · Copy the token from BotFather's reply again");
    expect(await telegramFails(refused('not_bot', 'telegram_disconnected'))).toBe('Not a bot token · Enter the token BotFather sent');
    for (const lang of ['ko', 'en']) {
      localStorage.setItem('eb.lang', lang);
      const line = await telegramFails({ code: 'invalid', alert: 'telegram_disconnected' });
      expect(line).not.toMatch(/끊김|disconnected/i);
    }
  });

  it('Discord: refused token, another app, Public Key, hidden channel each say what to fix (ko and en)', async () => {
    const ko = {
      token_refused: '봇 토큰 거부 · Bot › Reset Token 후 새 토큰 입력',
      other_app: '다른 앱의 봇 토큰 · Application ID와 같은 앱의 토큰 입력',
      key_mismatch: 'Public Key 불일치 · General Information에서 재복사 또는 비우기',
      channel_hidden: '채널 접근 불가 · 봇 초대 후 채널 ID 재확인',
    };
    const en = {
      token_refused: 'Discord refused the bot token · In Bot, select Reset Token and enter the new token',
      other_app: 'A bot token of another app · Enter the token of the app with this Application ID',
      key_mismatch: "The Public Key doesn't match this app · Copy it again from General Information, or leave it empty",
      channel_hidden: "The bot can't see this channel · Invite the bot to its server, then check the channel ID",
    };
    for (const [lang, lines] of [['ko', ko], ['en', en]] as const) {
      localStorage.setItem('eb.lang', lang);
      for (const [cause, line] of Object.entries(lines)) expect(await discordFails(refused(cause, 'discord_disconnected'))).toBe(line);
      expect(await discordFails({ code: 'invalid', alert: 'discord_disconnected' })).not.toMatch(/끊김|disconnected/i);
    }
  });
});

describe('Telegram guide', () => {
  it('BotFather link, /newbot to copy, name, username ending in bot, token, Start (ko and en)', async () => {
    localStorage.setItem('eb.lang', 'ko');
    fakeHost({ telegram: false });
    const ko = await open(<TelegramConnect />);
    const steps = guide(ko, 'Telegram 봇 연결 순서');
    expect(steps.map((s) => s.text)).toEqual([
      '@BotFather 대화 열기',
      '/newbot 전송',
      '봇 이름 전송',
      '봇 사용자 이름 전송 · bot으로 끝남',
      '답장의 토큰 복사 › 아래 칸에 붙여넣기 › 연결',
      '연결 후 봇 대화에서 시작(Start) 누르기',
    ]);
    expect(steps[1].copies).toEqual(['/newbot']);
    expect(steps[3].all).toContain('예: example_mail_bot');
    const open_ = opened();
    await click([...ko.querySelectorAll('button')].find((b) => b.textContent === 'Telegram에서 열기')!);
    expect(open_).toHaveBeenCalledWith('https://t.me/BotFather', '_blank', 'noopener');
    // Each instruction once: no one-line how-to above the steps.
    expect(outsideGuides(ko)).not.toContain('BotFather');

    document.body.innerHTML = '';
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ telegram: false });
    const en = await open(<TelegramConnect />);
    expect(guide(en, 'Connect a Telegram bot').map((s) => s.text)).toContain("Send a username ending in 'bot'");
  });
});

describe('Discord guide', () => {
  it('seven steps; the invite link is built from the Application ID typed in, with scope bot and three permissions', async () => {
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ discord: false });
    const host = await open(<DiscordConnect />);
    let steps = guide(host, 'Connect a Discord bot');
    expect(steps.map((s) => s.text)).toEqual([
      'Enter an app name in the Developer Portal, then Create',
      'In General Information, copy the Application ID and the Public Key (optional) into the fields below',
      'In Bot, select Reset Token and copy the token into Bot token below',
      'Invite the bot to your server: choose the server, then authorize',
      'In the Discord app, turn on User Settings › Advanced › Developer Mode',
      'Copy the channel ID and your user ID (optional) into the fields below',
      'After connecting, paste the URL shown into General Information › Interactions Endpoint URL, then Save Changes',
    ]);
    expect(steps[0].links).toEqual([{ name: 'Open Developer Portal', on: true }]);
    // No Application ID yet: the invite link waits for it.
    expect(steps[3].links).toEqual([{ name: 'Open invite link', on: false }]);
    expect(steps[3].all).toContain('Enter the Application ID first');
    expect(steps[5].all).toContain('Right-click the channel › Copy Channel ID · Right-click your profile › Copy User ID');
    // Each instruction once: no one-line how-to, and the field hints keep only what the steps do not say.
    for (const s of ['Developer Portal', 'Developer Mode', 'Copy Channel ID', 'Copy User ID', 'add it to your server']) expect(outsideGuides(host)).not.toContain(s);
    expect(hintOf(host, 'Channel ID')).toBeNull();
    expect(hintOf(host, 'Public key')).toBe('Optional · Read with the bot token when empty');
    expect(hintOf(host, 'Discord user ID')).toBe('Optional · Approval buttons stay off without it');
    // Fields in the order the steps copy them; no server yet is a branch of the invite step.
    expect([...host.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Application ID', 'Public key', 'Bot token', 'Channel ID', 'Discord user ID']);
    expect(steps[3].all).toContain('No server? In the Discord app, select Add a Server (+), then Create My Own and Create, then invite the bot');

    const appId = host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    await act(async () => typeInto(appId, '100000000000000042'));
    steps = guide(host, 'Connect a Discord bot');
    expect(steps[3].links).toEqual([{ name: 'Open invite link', on: true }]);
    expect(steps[3].all).toContain('Scope bot · Permissions: View Channels, Send Messages, Pin Messages');
    const open_ = opened();
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Open invite link')!);
    const url = new URL(open_.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe('https://discord.com/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: '100000000000000042', scope: 'bot', permissions: String(1024 + 2048 + 2 ** 51) });
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Open Developer Portal')!);
    expect(open_).toHaveBeenLastCalledWith('https://discord.com/developers/applications?new_application=true', '_blank', 'noopener');
  });

  it('no invite link for a value that is not an id', () => {
    expect(discordInviteUrl('')).toBeNull();
    expect(discordInviteUrl('my-app')).toBeNull();
    expect(discordInviteUrl(' 100000000000000042 ')).toContain('client_id=100000000000000042');
  });

  it('Korean labels as Discord shows them', async () => {
    localStorage.setItem('eb.lang', 'ko');
    fakeHost({ discord: false });
    const host = await open(<DiscordConnect />);
    const steps = guide(host, 'Discord 봇 연결 순서');
    expect(steps[2].text).toBe('Bot › Reset Token › 토큰 복사 › 아래 봇 토큰 칸');
    expect(steps[4].text).toBe('Discord 앱 › 사용자 설정 › 고급 › 개발자 모드 켜기');
    expect(steps[5].all).toContain('채널 우클릭 › 채널 ID 복사하기 · 내 프로필 우클릭 › 사용자 ID 복사하기');
    for (const s of ['개발자 모드', '채널 ID 복사하기', '사용자 ID 복사하기', '내 서버에 초대']) expect(outsideGuides(host)).not.toContain(s);
    expect(hintOf(host, '채널 ID')).toBeNull();
    expect(hintOf(host, 'Discord 사용자 ID')).toBe('선택 · 비우면 Discord 승인 버튼 꺼짐');
  });
});

describe('AI CLI guide', () => {
  const missing: CliStatusView[] = [
    { id: 'claude-code', installed: false, signedIn: null, version: null, problem: 'cli_missing' },
    { id: 'codex', installed: false, signedIn: null, version: null, problem: 'cli_missing' },
  ];

  async function cliForm(clis: CliStatusView[], platform: AppConfig['platform'] = 'darwin') {
    fakeHost({ aiKeyInWorker: false, noAi: true, local: { via: null, provider: null, model: null, cli: null, keyOnDevice: false }, clis });
    const host = await open(<AiConnect />, platform);
    await click([...host.querySelectorAll('[role="radio"]')].find((r) => /Local CLI|로컬 CLI/.test(r.textContent ?? ''))!);
    await flush();
    return host;
  }

  it('none installed: install command per CLI, sign-in command per CLI, then Check again', async () => {
    localStorage.setItem('eb.lang', 'en');
    const host = await cliForm(missing);
    const steps = guide(host, 'Install a CLI');
    expect(steps.map((s) => s.text)).toEqual(['Install a CLI: run one of these', 'Sign in: run it in the same window, then sign in to your subscription in the browser', 'Then check again']);
    // Where the terminal is, on this computer.
    expect(steps[0].all).toContain('In Terminal: press Command-Space and type Terminal');
    expect(steps[0].copies).toEqual(['curl -fsSL https://claude.ai/install.sh | bash', 'curl -fsSL https://chatgpt.com/codex/install.sh | sh']);
    expect(steps[0].all).toContain('Claude Code');
    expect(steps[1].copies).toEqual(['claude auth login', 'codex login']);
    expect(steps[2].links.map((l) => l.name)).toEqual(['Check again']);
    // Each instruction once: the CLI list has no hint restating the steps.
    expect(hintOf(host, 'CLI')).toBeNull();
  });

  it('Windows: the PowerShell installers', async () => {
    localStorage.setItem('eb.lang', 'ko');
    const host = await cliForm(missing, 'win32');
    const steps = guide(host, 'CLI 설치 순서');
    expect(steps[0].text).toBe('CLI 설치 · 아래 중 하나 실행');
    expect(steps[0].all).toContain('PowerShell: 시작 메뉴에서 "Windows PowerShell" 검색');
    expect(steps[0].copies).toEqual(['irm https://claude.ai/install.ps1 | iex', 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"']);
  });

  it('one CLI ready, the other missing: picking the missing one shows its own install steps, and Connect waits for it', async () => {
    localStorage.setItem('eb.lang', 'en');
    const sent = fakeHost({ aiKeyInWorker: false, noAi: true, local: { via: null, provider: null, model: null, cli: null, keyOnDevice: false }, clis: [
      { id: 'claude-code', installed: true, signedIn: true, version: '2.0.0', problem: null },
      { id: 'codex', installed: false, signedIn: null, version: null, problem: 'cli_missing' },
    ] });
    const host = await open(<AiConnect />, 'linux');
    await click([...host.querySelectorAll('[role="radio"]')].find((r) => /Local CLI/.test(r.textContent ?? ''))!);
    await flush();
    expect(host.querySelector('ol[aria-label="Install a CLI"]')).toBeNull();
    await click(host.querySelectorAll<HTMLInputElement>('input[name="cli"]')[1]);
    const steps = guide(host, 'Install a CLI');
    expect(steps.map((s) => s.text)).toEqual(['Install the CLI: run this', 'Sign in: run it in the same window, then sign in to your subscription in the browser', 'Then check again']);
    expect(steps[0].copies).toEqual(['curl -fsSL https://chatgpt.com/codex/install.sh | sh']);
    expect(steps[0].all).toContain('In your terminal app');
    expect(steps[1].copies).toEqual(['codex login']);
    await click(button(host, 'Connect AI')!);
    expect(host.textContent).toContain('Install and sign in to the chosen CLI: follow the steps, then check again');
    expect(sent.filter((s) => s.method === 'PUT')).toEqual([]);
    // The ready one: no steps.
    await click(host.querySelectorAll<HTMLInputElement>('input[name="cli"]')[0]);
    expect(host.querySelector('ol[aria-label="Install a CLI"]')).toBeNull();
  });

  it("model ID optional: empty connects with the CLI's default model", async () => {
    localStorage.setItem('eb.lang', 'en');
    const sent = fakeHost({ aiKeyInWorker: false, noAi: true, local: { via: null, provider: null, model: null, cli: null, keyOnDevice: false }, clis: [{ id: 'claude-code', installed: true, signedIn: true, version: '2.0.0', problem: null }] });
    const host = await open(<AiConnect />);
    await click([...host.querySelectorAll('[role="radio"]')].find((r) => /Local CLI/.test(r.textContent ?? ''))!);
    await flush();
    expect(hintOf(host, 'Model')).toBe("Optional · Empty uses the CLI's default model");
    await click(host.querySelector<HTMLInputElement>('input[name="cli"]')!);
    await click(button(host, 'Connect AI')!);
    await flush();
    expect(sent.filter((s) => s.method === 'PUT')).toEqual([{ method: 'PUT', path: '/host/connections/ai', body: { via: 'cli', provider: 'anthropic', model: '', cli: 'claude-code' } }]);
    // A malformed ID is still caught before it is sent.
    document.body.innerHTML = '';
    const sent2 = fakeHost({ aiKeyInWorker: false, noAi: true, local: { via: null, provider: null, model: null, cli: null, keyOnDevice: false }, clis: [{ id: 'claude-code', installed: true, signedIn: true, version: '2.0.0', problem: null }] });
    const again = await open(<AiConnect />);
    await click([...again.querySelectorAll('[role="radio"]')].find((r) => /Local CLI/.test(r.textContent ?? ''))!);
    await flush();
    await click(again.querySelector<HTMLInputElement>('input[name="cli"]')!);
    await act(async () => typeInto([...again.querySelectorAll<HTMLInputElement>('input')].find((i) => i.placeholder === 'Model ID')!, 'bad model'));
    await click(button(again, 'Connect AI')!);
    expect(again.textContent).toContain('Invalid model ID');
    expect(sent2.filter((s) => s.method === 'PUT')).toEqual([]);
  });

  it('a CLI saved with no model ID shows as connected, on its default model', async () => {
    localStorage.setItem('eb.lang', 'en');
    fakeHost({ aiKeyInWorker: false, aiModel: null, local: { via: 'cli', provider: 'anthropic', model: null, cli: 'claude-code', keyOnDevice: false } });
    const host = await open(<AiConnect />);
    expect(host.textContent).toContain("Anthropic · CLI's default model");
    expect(button(host, 'Connect AI')).toBeUndefined();
  });

  it('installed but signed out: no install step; one ready CLI: no guide', async () => {
    localStorage.setItem('eb.lang', 'en');
    const signedOut = await cliForm([{ id: 'codex', installed: true, signedIn: false, version: '0.1.0', problem: 'cli_login_required' }]);
    expect(guide(signedOut, 'Install a CLI').map((s) => s.copies)).toEqual([['codex login'], []]);
    document.body.innerHTML = '';
    const ready = await cliForm([{ id: 'codex', installed: true, signedIn: true, version: '0.1.0', problem: null }]);
    expect(ready.querySelector('ol[aria-label="Install a CLI"]')).toBeNull();
  });

  it('every CLI status code reads as copy, never as the code itself', async () => {
    // Exhaustive like errors.ts: one copy key per code the host sends.
    expect(Object.keys(CLI_PROBLEM_KEY).sort()).toEqual([...CLI_PROBLEMS].sort());
    const rows = (host: HTMLElement) => [...host.querySelectorAll('input[name="cli"]')].map((i) => i.closest('label')!.textContent);
    const pairs: CliStatusView[][] = [
      [
        { id: 'claude-code', installed: false, signedIn: null, version: null, problem: 'cli_missing' },
        { id: 'codex', installed: true, signedIn: false, version: '0.1.0', problem: 'cli_login_required' },
      ],
      [
        { id: 'claude-code', installed: true, signedIn: null, version: null, problem: 'cli_npm_shim' },
        { id: 'codex', installed: true, signedIn: null, version: null, problem: 'cli_check_failed' },
      ],
    ];
    const copy = {
      ko: ['CLI 미설치', 'CLI 로그인 필요', 'npm 설치본 미지원 · 공식 설치 명령으로 재설치', 'CLI 확인 실패'],
      en: ['Not installed', 'Sign in from a terminal', 'npm install not supported · Reinstall with the official installer', 'Check failed'],
    };
    for (const lang of ['ko', 'en'] as const) {
      localStorage.setItem('eb.lang', lang);
      const seen: string[] = [];
      for (const clis of pairs) {
        const host = await cliForm(clis);
        for (const code of CLI_PROBLEMS) expect(host.textContent).not.toContain(code);
        seen.push(...rows(host).map((r) => r ?? ''));
        document.body.innerHTML = '';
      }
      copy[lang].forEach((text, i) => expect(seen[i]).toContain(text));
    }
    // An npm install on Windows is not run: the guide gives the official installer for it.
    localStorage.setItem('eb.lang', 'en');
    const shim = await cliForm([{ id: 'codex', installed: true, signedIn: null, version: null, problem: 'cli_npm_shim' }], 'win32');
    expect(guide(shim, 'Install a CLI')[0].copies).toEqual(['powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"']);
    document.body.innerHTML = '';

    // A code from a newer host than this screen: a failed check, still not the code.
    localStorage.setItem('eb.lang', 'en');
    const later = await cliForm([{ id: 'codex', installed: true, signedIn: true, version: '0.1.0', problem: 'cli_timeout' as CliProblem }]);
    expect(later.textContent).not.toContain('cli_timeout');
    expect(rows(later)[0]).toContain('Check failed · 0.1.0');
  });
});
