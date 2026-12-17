/**
 * An in-memory Cloudflare API for tests: a fetch that records every request and answers from state, with
 * the envelope, error codes and paths of the research notes. D1 runs real SQL on node:sqlite, so migrations
 * and the rows the host writes can be asserted. Never reaches the network.
 */
import { DatabaseSync } from 'node:sqlite';

export interface Recorded {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  /** Parsed JSON, or for multipart: { metadata, parts: { name: { type, text } } }. */
  body: unknown;
}

interface Script {
  metadata: Record<string, unknown>;
  modules: Record<string, { type: string; text: string }>;
  secrets: Record<string, string>;
  schedules: string[];
  subdomainEnabled: boolean;
}

interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  priority?: number;
  matchers: { type: string; field?: string; value?: string }[];
  actions: { type: string; value?: string[] }[];
  source?: string;
  owner_worker_tag?: string;
}

export interface FakeZone {
  id: string;
  name: string;
  accountId: string;
  status?: 'initializing' | 'pending' | 'active' | 'moved';
  type?: 'full' | 'partial';
  mx?: string[];
}

export interface FakeDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  priority?: number;
  proxied: boolean;
  ttl?: number;
  comment?: string;
}

export interface FakeOptions {
  token?: string;
  tokenKind?: 'user' | 'account';
  tokenStatus?: 'active' | 'disabled' | 'expired';
  accounts?: { id: string; name: string }[];
  zones?: FakeZone[];
}

const PERMISSION_OF: [RegExp, string][] = [
  [/^\/accounts$/, 'Account Settings'],
  [/^\/accounts\/[^/]+\/workers\//, 'Workers Scripts'],
  [/^\/accounts\/[^/]+\/d1\//, 'D1'],
  [/^\/accounts\/[^/]+\/r2\//, 'Workers R2 Storage'],
  [/^\/accounts\/[^/]+\/email\/sending/, 'Email Sending'],
  [/^\/zones\/[^/]+\/email\/sending/, 'Email Sending'],
  [/^\/accounts\/[^/]+\/email\/routing\/addresses/, 'Email Routing Addresses'],
  [/^\/zones\/[^/]+\/email\/routing\/rules/, 'Email Routing Rules'],
  [/^\/zones\/[^/]+\/email\/routing/, 'Zone Settings'],
  [/^\/zones\/[^/]+\/dns_records/, 'DNS'],
  [/^\/zones(\/[^/]+)?$/, 'Zone'],
];

class Fail {
  constructor(
    readonly status: number,
    readonly code: number,
    readonly message: string,
  ) {}
}

let seq = 0;
const uid = (p: string) => `${p}${(++seq).toString(16).padStart(8, '0')}`;

export function createFakeCloudflare(opts: FakeOptions = {}) {
  const token = opts.token ?? 'cfut_' + 'a'.repeat(40);
  const state = {
    token,
    tokenKind: opts.tokenKind ?? (token.startsWith('cfat_') ? 'account' : 'user'),
    tokenStatus: opts.tokenStatus ?? 'active',
    accounts: opts.accounts ?? [{ id: 'acc1', name: 'Example account' }],
    zones: (opts.zones ?? [{ id: 'zone1', name: 'example.com', accountId: 'acc1' }]).map((z) => ({ status: 'active' as const, type: 'full' as const, mx: [], ...z })),
    /** Permission groups the token lacks (calls answer 403 / 10000). */
    forbidden: new Set<string>(),
    r2Enabled: new Set<string>(['acc1']),
    databases: new Map<string, { uuid: string; name: string; accountId: string; db: DatabaseSync }>(),
    buckets: new Map<string, Set<string>>(),
    scripts: new Map<string, Script>(),
    subdomain: new Map<string, string>(),
    takenSubdomains: new Set<string>(),
    routing: new Map<string, { enabled: boolean; status: string }>(),
    rules: new Map<string, Rule[]>(),
    catchAll: new Map<string, Rule>(),
    destinations: new Map<string, { id: string; email: string; verified: string | null }[]>(),
    sending: new Map<string, { tag: string; name: string; enabled: boolean; status: string }[]>(),
    limits: new Map<string, unknown>(),
    /** Path prefixes that fail with a 500 (to test failures mid-way). */
    broken: new Set<string>(),
    /** DNS records per zone besides the apex MX of `zones[].mx` (created through the API or set by a test). */
    dns: new Map<string, FakeDnsRecord[]>(),
    /** Record names whose creation Cloudflare refuses (400), to test a write failing half-way. */
    dnsRefuse: new Set<string>(),
  };
  const requests: Recorded[] = [];

  const scriptKey = (a: string, s: string) => `${a}/${s}`;
  const zone = (id: string) => {
    const z = state.zones.find((x) => x.id === id);
    if (!z) throw new Fail(404, 7003, 'Could not route to /zones, perhaps your object identifier is invalid?');
    return z;
  };
  const script = (a: string, s: string) => {
    const sc = state.scripts.get(scriptKey(a, s));
    if (!sc) throw new Fail(404, 10007, 'workers.api.error.script_not_found');
    return sc;
  };
  const rawZone = (z: (typeof state.zones)[number]) => ({
    id: z.id,
    name: z.name,
    status: z.status,
    type: z.type,
    paused: false,
    account: { id: z.accountId, name: state.accounts.find((a) => a.id === z.accountId)?.name },
    name_servers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'],
    plan: { name: 'Free Website' },
  });
  const defaultCatchAll = (): Rule => ({ id: 'catchall', name: '', enabled: false, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] });

  function d1Query(db: DatabaseSync, sql: string, params: unknown[] = []) {
    const statements = sql.split(';').map((s) => s.trim()).filter(Boolean);
    if (statements.length > 1 && params.length === 0) {
      db.exec(sql);
      return statements.map(() => ({ results: [], success: true, meta: {} }));
    }
    const rows = db.prepare(sql).all(...(params as (string | number | null)[]));
    return [{ results: rows.map((r) => ({ ...r })), success: true, meta: {} }];
  }

  function page<T>(items: T[], q: URLSearchParams) {
    const per = Number(q.get('per_page') ?? 20);
    const p = Number(q.get('page') ?? 1);
    return { result: items.slice((p - 1) * per, p * per), result_info: { page: p, per_page: per, total_pages: Math.max(1, Math.ceil(items.length / per)), count: items.length } };
  }

  async function route(method: string, path: string, q: URLSearchParams, body: any): Promise<{ result: unknown; result_info?: unknown; messages?: unknown[] }> {
    let m: RegExpMatchArray | null;
    if (path === '/user/tokens/verify') {
      if (state.tokenKind !== 'user') throw new Fail(401, 1000, 'Invalid API Token');
      return { result: { id: 'tok1', status: state.tokenStatus }, messages: [{ code: 10000, message: 'This API Token is valid and active' }] };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/tokens\/verify$/))) {
      if (state.tokenKind !== 'account') throw new Fail(401, 1000, 'Invalid API Token');
      return { result: { id: 'tok1', status: state.tokenStatus } };
    }
    if (path === '/accounts') return page(state.accounts, q);
    if (path === '/zones') {
      const acct = q.get('account.id');
      const name = q.get('name');
      return page(state.zones.filter((z) => (!acct || z.accountId === acct) && (!name || z.name === name)).map(rawZone), q);
    }
    if ((m = path.match(/^\/zones\/([^/]+)$/))) return { result: rawZone(zone(m[1])) };
    if ((m = path.match(/^\/zones\/([^/]+)\/dns_records$/))) {
      const z = zone(m[1]);
      const all: FakeDnsRecord[] = [...z.mx.map((content, i) => ({ id: `mx${i}`, type: 'MX', name: z.name, content, priority: 10, proxied: false })), ...(state.dns.get(z.id) ?? [])];
      if (method === 'POST') {
        // A Read-only DNS grant: listing works, writing is refused.
        if (state.forbidden.has('DNS Write')) throw new Fail(403, 10000, 'Authentication error');
        // `name` is the complete name; like Cloudflare, a name outside the zone gets the zone appended.
        let name = String(body?.name ?? '').toLowerCase().replace(/\.$/, '');
        if (name === '@') name = z.name;
        if (name !== z.name && !name.endsWith(`.${z.name}`)) name = `${name}.${z.name}`;
        if (state.dnsRefuse.has(name)) throw new Fail(400, 9005, 'Content for record is invalid.');
        if (!['MX', 'TXT', 'CNAME', 'A', 'AAAA'].includes(body.type)) throw new Fail(400, 9004, 'This record type is not supported by the fake.');
        if (body.proxied === true && !['A', 'AAAA', 'CNAME'].includes(body.type)) throw new Fail(400, 9004, 'This record type cannot be proxied.');
        if (body.type === 'MX' && !(Number.isInteger(body.priority) && body.priority >= 0 && body.priority <= 65535)) throw new Fail(400, 9100, 'MX records need a priority.');
        let content = String(body.content ?? '');
        if (body.type === 'TXT') {
          // Quoted character strings of at most 255 bytes each (RFC 1035); unquoted text is quoted, as Cloudflare does.
          const quoted = /^"(?:[^"\\]|\\.)*"(?:\s+"(?:[^"\\]|\\.)*")*$/.test(content.trim());
          if (!quoted && content.includes('"')) throw new Fail(400, 9005, 'Content for TXT record is invalid: inconsistent quotation marks.');
          if (!quoted) content = `"${content}"`;
          const strings = (content.match(/"((?:[^"\\]|\\.)*)"/g) ?? []).map((q) => q.slice(1, -1).replace(/\\(.)/g, '$1'));
          if (strings.some((x) => new TextEncoder().encode(x).length > 255)) throw new Fail(400, 9005, 'Content for TXT record is invalid: a string is longer than 255 bytes.');
        }
        const plain = (r: { type: string; content: string }) => (r.type === 'TXT' ? (r.content.match(/"((?:[^"\\]|\\.)*)"/g)?.map((q) => q.slice(1, -1)).join('') ?? r.content) : r.content.toLowerCase());
        const same = all.filter((r) => r.name === name);
        if (same.some((r) => r.type === body.type && plain(r) === plain({ type: body.type, content }))) throw new Fail(400, 81058, 'An identical record already exists.');
        if (body.type === 'CNAME' ? same.length > 0 : same.some((r) => r.type === 'CNAME')) throw new Fail(400, 81053, 'A CNAME record with that host already exists.');
        const rec: FakeDnsRecord = { id: uid('rec'), type: body.type, name, content, priority: body.priority, proxied: body.proxied === true, ttl: body.ttl, comment: body.comment };
        state.dns.set(z.id, [...(state.dns.get(z.id) ?? []), rec]);
        return { result: rec };
      }
      const name = q.get('name')?.toLowerCase();
      const type = q.get('type');
      return page(all.filter((r) => (!name || r.name === name) && (!type || r.type === type)), q);
    }
    // D1
    if ((m = path.match(/^\/accounts\/([^/]+)\/d1\/database$/))) {
      const list = [...state.databases.values()].filter((d) => d.accountId === m![1]);
      if (method === 'GET') return page(list.filter((d) => !q.get('name') || d.name.includes(q.get('name')!)).map(({ uuid, name }) => ({ uuid, name })), q);
      const uuid = uid('db-');
      state.databases.set(uuid, { uuid, name: body.name, accountId: m[1], db: new DatabaseSync(':memory:') });
      return { result: { uuid, name: body.name, created_at: new Date().toISOString() } };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/d1\/database\/([^/]+)\/query$/))) {
      const d = state.databases.get(m[2]);
      if (!d) throw new Fail(404, 7404, 'Database not found');
      try {
        if (body.batch) return { result: body.batch.flatMap((s: { sql: string; params?: unknown[] }) => d1Query(d.db, s.sql, s.params)) };
        return { result: d1Query(d.db, body.sql, body.params) };
      } catch (e) {
        throw new Fail(400, 7500, `${(e as Error).message}: SQLITE_ERROR`);
      }
    }
    // R2
    if ((m = path.match(/^\/accounts\/([^/]+)\/r2\/buckets$/))) {
      if (!state.r2Enabled.has(m[1])) throw new Fail(403, 10042, 'Please enable R2 through the Cloudflare Dashboard.');
      const set = state.buckets.get(m[1]) ?? new Set<string>();
      state.buckets.set(m[1], set);
      if (method === 'GET') return { result: { buckets: [...set].filter((n) => n.includes(q.get('name_contains') ?? '')).map((name) => ({ name })) } };
      if (set.has(body.name)) throw new Fail(409, 10073, 'The bucket you tried to create already exists');
      set.add(body.name);
      return { result: { name: body.name } };
    }
    // Workers
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/scripts$/))) return { result: [...state.scripts.keys()].filter((k) => k.startsWith(`${m![1]}/`)).map((k) => ({ id: k.split('/')[1] })) };
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/scripts\/([^/]+)$/)) && method === 'PUT') {
      const prev = state.scripts.get(scriptKey(m[1], m[2]));
      const keep: string[] = body.metadata.keep_bindings ?? [];
      state.scripts.set(scriptKey(m[1], m[2]), {
        metadata: body.metadata,
        modules: body.parts,
        secrets: prev && keep.includes('secret_text') ? prev.secrets : {},
        schedules: prev?.schedules ?? [],
        subdomainEnabled: prev?.subdomainEnabled ?? false,
      });
      return { result: { id: m[2], etag: uid('etag-'), handlers: ['fetch', 'email', 'scheduled'] } };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/scripts\/([^/]+)\/settings$/)) && method === 'GET') {
      // Bindings as Cloudflare reports them: plain text with its value, secrets by name only.
      const sc = script(m[1], m[2]);
      const plain = (sc.metadata.bindings ?? []) as { type: string; name: string }[];
      return { result: { bindings: [...plain, ...Object.keys(sc.secrets).map((name) => ({ type: 'secret_text', name }))] } };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/scripts\/([^/]+)\/secrets$/))) {
      const sc = script(m[1], m[2]);
      if (method === 'GET') return { result: Object.keys(sc.secrets).map((name) => ({ name, type: 'secret_text' })) };
      sc.secrets[body.name] = body.text;
      return { result: { name: body.name, type: 'secret_text' } };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/scripts\/([^/]+)\/secrets\/([^/]+)$/))) {
      const sc = script(m[1], m[2]);
      const name = decodeURIComponent(m[3]);
      if (!(name in sc.secrets)) throw new Fail(404, 10056, 'secret not found');
      delete sc.secrets[name];
      return { result: null };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/subdomain$/))) {
      if (method === 'GET') {
        const s = state.subdomain.get(m[1]);
        if (!s) throw new Fail(404, 10007, 'This account does not have a workers.dev subdomain');
        return { result: { subdomain: s } };
      }
      if (state.takenSubdomains.has(body.subdomain)) throw new Fail(409, 10031, 'Subdomain unavailable');
      state.subdomain.set(m[1], body.subdomain);
      state.takenSubdomains.add(body.subdomain);
      return { result: { subdomain: body.subdomain } };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/scripts\/([^/]+)\/subdomain$/))) {
      const sc = script(m[1], m[2]);
      if (method === 'POST') sc.subdomainEnabled = !!body.enabled;
      return { result: { enabled: sc.subdomainEnabled, previews_enabled: false } };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/workers\/scripts\/([^/]+)\/schedules$/))) {
      const sc = script(m[1], m[2]);
      if (method === 'PUT') sc.schedules = (body as { cron: string }[]).map((s) => s.cron);
      return { result: { schedules: sc.schedules.map((cron) => ({ cron })) } };
    }
    // Email Routing
    if ((m = path.match(/^\/zones\/([^/]+)\/email\/routing$/))) {
      const z = zone(m[1]);
      const r = state.routing.get(z.id) ?? { enabled: false, status: 'unconfigured' };
      return { result: { id: z.id, name: z.name, ...r } };
    }
    if ((m = path.match(/^\/zones\/([^/]+)\/email\/routing\/dns$/)) && method === 'POST') {
      const z = zone(m[1]);
      if (z.mx.some((t) => !t.endsWith('.mx.cloudflare.net'))) throw new Fail(400, 2008, 'Non-Cloudflare MX records exist');
      z.mx = ['route1.mx.cloudflare.net', 'route2.mx.cloudflare.net', 'route3.mx.cloudflare.net'];
      state.routing.set(z.id, { enabled: true, status: 'ready' });
      return { result: { id: z.id, name: z.name, enabled: true, status: 'ready' } };
    }
    if ((m = path.match(/^\/zones\/([^/]+)\/email\/routing\/rules\/catch_all$/))) {
      zone(m[1]);
      if (method === 'PUT') state.catchAll.set(m[1], { id: 'catchall', ...body });
      return { result: state.catchAll.get(m[1]) ?? defaultCatchAll() };
    }
    if ((m = path.match(/^\/zones\/([^/]+)\/email\/routing\/rules$/))) {
      zone(m[1]);
      const list = state.rules.get(m[1]) ?? [];
      state.rules.set(m[1], list);
      if (method === 'GET') return page(list, q);
      const rule = { id: uid('rule-'), ...body };
      list.push(rule);
      return { result: rule };
    }
    if ((m = path.match(/^\/zones\/([^/]+)\/email\/routing\/rules\/([^/]+)$/))) {
      const list = state.rules.get(m[1]) ?? [];
      const i = list.findIndex((r) => r.id === m![2]);
      if (i < 0) throw new Fail(404, 2020, 'Rule not found');
      if (method === 'DELETE') return { result: list.splice(i, 1)[0] };
      if (method === 'PUT') list[i] = { ...body, id: m[2] };
      return { result: list[i] };
    }
    if ((m = path.match(/^\/accounts\/([^/]+)\/email\/routing\/addresses$/))) {
      const list = state.destinations.get(m[1]) ?? [];
      state.destinations.set(m[1], list);
      if (method === 'GET') return page(list, q);
      const d = { id: uid('dest-'), email: body.email, verified: null };
      list.push(d);
      return { result: d };
    }
    // Email Sending
    if ((m = path.match(/^\/accounts\/([^/]+)\/email\/sending\/limits$/))) {
      return { result: state.limits.get(m[1]) ?? { quota: { unit: 'day', value: 100 }, usage: { sent: 3, over_quota: false, resets_at: '2026-12-18T00:00:00Z' }, recipient_mode: 'verified_only' } };
    }
    if ((m = path.match(/^\/zones\/([^/]+)\/email\/sending\/subdomains$/))) {
      const list = state.sending.get(m[1]) ?? [];
      state.sending.set(m[1], list);
      if (method === 'GET') return { result: list.map(({ status, ...r }) => (void status, r)) };
      const hit = list.find((s) => s.name === body.name);
      if (hit) hit.enabled = true;
      const row = hit ?? { tag: uid('send-'), name: body.name, enabled: true, status: 'unconfigured' };
      if (!hit) list.push(row);
      return { result: { tag: row.tag, name: row.name, enabled: row.enabled } };
    }
    if ((m = path.match(/^\/zones\/([^/]+)\/email\/sending\/subdomains\/([^/]+)\/dns\/status$/))) {
      const row = (state.sending.get(m[1]) ?? []).find((s) => s.tag === m![2]);
      if (!row) throw new Fail(404, 10404, 'not found');
      return { result: { status: row.status, records: [], errors: row.status === 'ready' ? [] : [{ code: 'dkim.missing' }] } };
    }
    throw new Fail(404, 7000, `No route for ${method} ${path}`);
  }

  async function readBody(init: RequestInit | undefined): Promise<unknown> {
    const b = init?.body;
    if (b === undefined || b === null) return undefined;
    if (b instanceof FormData) {
      const parts: Record<string, { type: string; text: string }> = {};
      let metadata: Record<string, unknown> = {};
      for (const [name, v] of b.entries()) {
        const blob = v as Blob;
        const text = typeof v === 'string' ? v : await blob.text();
        if (name === 'metadata') metadata = JSON.parse(text);
        else parts[name] = { type: typeof v === 'string' ? 'text/plain' : blob.type, text };
      }
      return { metadata, parts };
    }
    return JSON.parse(String(b));
  }

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin !== 'https://api.cloudflare.com') throw new TypeError(`fake Cloudflare: unexpected host ${url.origin}`);
    const path = url.pathname.replace(/^\/client\/v4/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const body = await readBody(init);
    requests.push({ method, path, query: url.searchParams, headers, body });
    const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
    const fail = (f: Fail) => json(f.status, { success: false, errors: [{ code: f.code, message: f.message }], messages: [], result: null });
    if (!headers.get('user-agent')?.startsWith('email-blast/')) return fail(new Fail(403, 1010, 'Browser signature banned'));
    if (headers.get('authorization') !== `Bearer ${state.token}`) {
      return path === '/user/tokens/verify' ? fail(new Fail(401, 1000, 'Invalid API Token')) : fail(new Fail(401, 10000, 'Authentication error'));
    }
    for (const prefix of state.broken) if (path.startsWith(prefix)) return fail(new Fail(500, 10002, 'Internal error'));
    const group = PERMISSION_OF.find(([re]) => re.test(path))?.[1];
    if (group && state.forbidden.has(group)) return fail(new Fail(403, 10000, 'Authentication error'));
    try {
      const r = await route(method, path, url.searchParams, body);
      return json(200, { success: true, errors: [], messages: r.messages ?? [], result: r.result, ...(r.result_info ? { result_info: r.result_info } : {}) });
    } catch (e) {
      if (e instanceof Fail) return fail(e);
      throw e;
    }
  };

  return {
    state,
    requests,
    fetch: fetchImpl as typeof fetch,
    /** Requests whose path matches, optionally of one method. */
    calls(re: RegExp, method?: string) {
      return requests.filter((r) => re.test(r.path) && (!method || r.method === method));
    },
    database(name: string) {
      return [...state.databases.values()].find((d) => d.name === name)?.db ?? null;
    },
    script(accountId: string, name: string) {
      return state.scripts.get(scriptKey(accountId, name)) ?? null;
    },
  };
}

export type FakeCloudflare = ReturnType<typeof createFakeCloudflare>;

export const UA = 'email-blast/0.0.0-test (desktop; darwin)';
