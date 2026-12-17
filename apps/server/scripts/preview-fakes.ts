/// <reference lib="dom.iterable" />
// (The Cloudflare fake iterates FormData.)
/**
 * Setup screen preview, development only (never imported by src/): the host's test fakes
 * (packages/host/test/setup-fakes.ts) put into named states, so every setup step and its failures can be
 * opened in a browser or Electron. Everything is in memory; nothing reaches the network or a local AI CLI.
 */
import type { CliStatusView, Connections, MessageSummary, SetupState } from '@email-blast/api';
import { SECRET, STATE, createHostApp } from '@email-blast/host';
import { CF_TOKEN, RESEND_KEY, WORKER_URL, connectCloudflare, createFakes, provisionAll, type Fakes } from '../../../packages/host/test/setup-fakes.ts';
import type { FakeOptions } from '../../../packages/cloudflare/test/fake-cloudflare.ts';

export const SCENARIOS = [
  /** Nothing saved: step 1. */
  'fresh',
  /** Domain saved: the Cloudflare token step. Paste `previewToken` to pass. */
  'token',
  /** The token lacks D1 and Email Routing Rules, and R2 is not enabled. */
  'token-missing',
  /** The domain's DNS is not on Cloudflare yet. */
  'token-dns',
  /** Another mail service holds the MX records (notice on the token step; with step 3, a stop at routing). */
  'other-mail',
  /** Token passed: receiving setup ready to start; it runs to the end. */
  'receiving',
  /** Receiving setup stops at R2 (not enabled); `/preview/enable-r2` turns it on so a retry resumes. */
  'r2',
  /** Receiving setup stops at the Worker upload: the token lacks Workers Scripts · Edit. */
  'permission',
  /** Provisioned, with routing rules that forward elsewhere and an old catch-all: the rules step. */
  'rules',
  /** Provisioned: the receive test step (`/preview/arrive` delivers the test mail). */
  'test',
  /** Provisioned: an optional step (pass `step`: 6 sending, 7 AI, 8 alerts, 9 done). */
  'optional',
  /**
   * Set up, the app open: Cloudflare sending, AI and Discord connected from another device (no AI key here, no
   * Discord user id), example.net with another service's MX and example.org to add (Settings › Domains).
   */
  'settings',
  /** Set up, but the Worker refuses this device's token (revoked from another device). */
  'revoked',
  /**
   * Set up with Resend connected and no domain in the Resend account yet; example.com's zone already holds another
   * SPF on send.example.com (a conflict). Each DNS write takes 1.5 s here, so the progress can be seen.
   */
  'resend-dns',
  /** resend-dns with a Cloudflare token whose DNS permission is Read only (made before the template had Edit). */
  'resend-dns-readonly',
] as const;
export type Scenario = (typeof SCENARIOS)[number];

const ZONE = { id: 'zone1', name: 'example.com', accountId: 'acc1' };
const ALL_STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

function options(s: Scenario): FakeOptions {
  if (s === 'token-dns') return { zones: [{ ...ZONE, status: 'pending' }] };
  if (s === 'other-mail') return { zones: [{ ...ZONE, mx: ['mx1.mail.example.net', 'mx2.mail.example.net'] }] };
  if (s === 'settings') {
    return {
      zones: [
        ZONE,
        { id: 'zone2', name: 'example.net', accountId: 'acc1', mx: ['mx1.mail.example.net'] },
        { id: 'zone3', name: 'example.org', accountId: 'acc1' },
        // Name servers not moved yet: Settings › Domains shows the registrar steps.
        { id: 'zone4', name: 'shop.example', accountId: 'acc1', status: 'pending' as const },
      ],
    };
  }
  return {};
}

const saved = (step: number, facts: Partial<SetupState> = {}): SetupState => ({
  step,
  domain: 'example.com',
  accountId: null,
  zoneId: null,
  completed: ALL_STEPS.filter((n) => n < step),
  provisioned: [],
  ...facts,
});

/** The fake Worker answers settings, limits, domains and messages; the setup's optional steps also read connections. */
async function connections(f: Fakes, scenario: Scenario): Promise<Connections> {
  const none = { connected: false, alert: null, checkedAt: null };
  const on = scenario === 'settings';
  // Resend counts as connected once PUT /host/connections/resend stored a key here.
  const resend = !!(await f.deps.secrets.get(SECRET.resendKey));
  return {
    resend: { ...none, connected: resend, domains: resend ? f.resend.domains.map((d) => ({ name: d.name, verified: d.status === 'verified' })) : [] },
    ai: { ...none, connected: on, provider: f.worker.settings.ai.provider, model: f.worker.settings.ai.model },
    telegram: { ...none, chatLinked: false, botName: null },
    discord: { ...none, connected: on, channelLinked: on },
    cloudflareSending: f.worker.domains.filter((d) => d.cfSending !== 'none').map((d) => ({ domain: d.domain, enabled: true })),
  };
}

/** Detecting CLIs runs them; the preview answers with a fixed view instead. */
const CLI_VIEW: CliStatusView[] = [
  { id: 'claude-code', installed: true, signedIn: true, version: '1.0.0', problem: null },
  { id: 'codex', installed: false, signedIn: null, version: null, problem: null },
];

export interface Preview {
  scenario: Scenario;
  fakes: Fakes;
  /** The host the server app wraps (the fakes' host plus the two answers above). */
  host: { fetch: (req: Request) => Response | Promise<Response> };
}

/** Builds the fakes in the named state; `step` overrides the saved setup step. */
export async function createPreview(scenario: Scenario, step?: number): Promise<Preview> {
  const f = createFakes(options(scenario));
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  const providerFetch = f.deps.fetch!;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === WORKER_URL && url.pathname === '/api/connections') {
      const auth = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('authorization');
      if (auth !== `Bearer ${await f.deps.secrets.get(SECRET.workerToken)}`) return json({ error: { code: 'unauthorized', message: 'Invalid token' } }, 401);
      return json(await connections(f, scenario));
    }
    if (scenario.startsWith('resend-dns') && url.origin === 'https://api.cloudflare.com' && url.pathname.endsWith('/dns_records') && (init?.method ?? 'GET').toUpperCase() === 'POST') {
      await new Promise((r) => setTimeout(r, 1500));
    }
    return providerFetch(input, init);
  }) as typeof fetch;
  // PREVIEW_MODE=server: the screens as the Linux server build shows them (AppConfig.mode).
  const build = process.env.PREVIEW_MODE === 'server' ? ({ mode: 'server', platform: 'linux' } as const) : {};
  const app = createHostApp({ ...f.deps, ...build, fetch: fetchImpl });
  const host = { fetch: (req: Request) => (new URL(req.url).pathname === '/host/ai/cli' ? json(CLI_VIEW) : app.fetch(req)) };

  // Like PUT /host/setup/state: the host-owned `provisioned` list stays.
  const write = async (s: SetupState) => {
    const prev = await f.deps.state.get(STATE.setup);
    const provisioned = prev ? (JSON.parse(prev) as SetupState).provisioned : [];
    await f.deps.state.set(STATE.setup, JSON.stringify({ ...s, provisioned }));
  };
  const connected = async (n: number) => {
    await connectCloudflare(f);
    await write(saved(n, { accountId: 'acc1', zoneId: 'zone1' }));
  };
  switch (scenario) {
    case 'fresh':
      break;
    case 'token-missing':
      f.cf.state.forbidden.add('D1');
      f.cf.state.forbidden.add('Email Routing Rules');
      f.cf.state.r2Enabled.clear();
      await write(saved(2));
      break;
    case 'token':
    case 'token-dns':
    case 'other-mail':
      // From step 3 on, the token step has passed (other-mail: receiving setup stops at routing).
      if ((step ?? 2) >= 3) await connected(step!);
      else await write(saved(2));
      break;
    case 'receiving':
    case 'r2':
    case 'permission':
      if (scenario === 'r2') f.cf.state.r2Enabled.clear();
      if (scenario === 'permission') f.cf.state.forbidden.add('Workers Scripts');
      // A catch-all that forwards today: step 3 shows it and the copy choice before the run replaces it.
      if (scenario === 'receiving') f.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['owner@example.net'] }] });
      await connected(step ?? 3);
      break;
    case 'rules':
      f.cf.state.catchAll.set('zone1', { id: 'catchall', name: 'Old', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['owner@example.net'] }] });
      f.cf.state.rules.set('zone1', [
        { id: 'r-sales', name: 'sales', enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'sales@example.com' }], actions: [{ type: 'forward', value: ['team@example.net'] }] },
        { id: 'r-info', name: 'info', enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'info@example.com' }], actions: [{ type: 'forward', value: ['info@example.org'] }] },
        { id: 'r-old', name: 'old', enabled: true, matchers: [{ type: 'literal', field: 'to', value: 'old@example.com' }], actions: [{ type: 'drop' }] },
      ]);
      await provisionAll(f);
      await write(saved(step ?? 4, { accountId: 'acc1', zoneId: 'zone1' }));
      break;
    case 'settings':
    case 'revoked':
      await provisionAll(f);
      await f.deps.state.delete(STATE.setup);
      if (scenario === 'revoked') {
        f.worker.revoked.push((await f.deps.secrets.get(SECRET.workerToken))!);
        break;
      }
      f.worker.settings.sending.mode = 'cloudflare';
      f.worker.settings.ai.provider = 'anthropic';
      f.worker.settings.ai.model = 'claude-sonnet-4-5';
      f.worker.settings.notify.discord = { channelId: '100000000000000001', approverId: null };
      break;
    case 'resend-dns':
    case 'resend-dns-readonly':
      await provisionAll(f);
      await f.deps.state.delete(STATE.setup);
      f.resend.domains = [];
      f.cf.state.dns.set('zone1', [{ id: 'own-spf', type: 'TXT', name: 'send.example.com', content: '"v=spf1 include:_spf.example.net ~all"', proxied: false }]);
      if (scenario === 'resend-dns-readonly') f.cf.state.forbidden.add('DNS Write');
      await (await f.req('/host/connections/resend', { method: 'PUT', body: { key: RESEND_KEY, plan: { daily: 100, monthly: 3000 } } })).text();
      break;
    case 'test':
    case 'optional':
      await provisionAll(f);
      await write(saved(step ?? (scenario === 'test' ? 5 : 6), { accountId: 'acc1', zoneId: 'zone1' }));
      break;
  }
  return { scenario, fakes: f, host };
}

/** "The test mail arrived": a message to the address the receive test is waiting for. */
export async function deliverTestMail(p: Preview): Promise<boolean> {
  const res = await p.host.fetch(new Request('http://preview.test/host/setup/receive-test'));
  const test = (await res.json()) as { address: string } | null;
  if (!test) return false;
  p.fakes.worker.messages.push({ id: 'm-preview', ourAddress: test.address } as MessageSummary);
  return true;
}

export const previewToken = CF_TOKEN;
