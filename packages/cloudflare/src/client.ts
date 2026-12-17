/**
 * The REST transport: bearer token, a descriptive User-Agent, the `{success, errors, result}` envelope, and
 * typed errors. Every operation module takes a `Cloudflare` from `createCloudflare`. fetch is injected so the
 * host can pass its own (tests pass a recorded fake).
 */
import { CloudflareError, classify, type CloudflareMessage } from './errors.ts';

export const API_BASE = 'https://api.cloudflare.com/client/v4';

export interface CloudflareOptions {
  token: string;
  /** Required: `email-blast/<version> (...)`. Cloudflare and workers.dev refuse some default library agents. */
  userAgent: string;
  fetch?: typeof fetch;
  baseUrl?: string;
}

export interface ResultInfo {
  page?: number;
  per_page?: number;
  total_pages?: number;
  count?: number;
  total_count?: number;
  cursor?: string;
}

export interface Envelope<T> {
  result: T;
  resultInfo: ResultInfo | null;
  messages: CloudflareMessage[];
}

export type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  query?: Query;
  /** JSON body (arrays allowed: cron schedules are a bare array). */
  body?: unknown;
  /** Multipart body (Worker upload). fetch sets the boundary. */
  form?: FormData;
}

export interface Cloudflare {
  request<T>(method: string, path: string, opts?: RequestOptions): Promise<Envelope<T>>;
  get<T>(path: string, query?: Query): Promise<T>;
  send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>;
  /** Every item of a page/per_page list (zones, accounts, rules…), up to `maxPages`. */
  pages<T>(path: string, query?: Query, maxPages?: number): Promise<T[]>;
}

function toQuery(q: Query = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

function asMessages(v: unknown): CloudflareMessage[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((e): e is { code?: unknown; message?: unknown } => !!e && typeof e === 'object')
    .map((e) => ({ code: typeof e.code === 'number' ? e.code : Number(e.code) || 0, message: String(e.message ?? '') }));
}

export function createCloudflare(opts: CloudflareOptions): Cloudflare {
  if (!opts.userAgent) throw new Error('createCloudflare: userAgent is required');
  const base = (opts.baseUrl ?? API_BASE).replace(/\/+$/, '');
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);

  async function request<T>(method: string, path: string, ro: RequestOptions = {}): Promise<Envelope<T>> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${opts.token}`,
      'User-Agent': opts.userAgent,
      Accept: 'application/json',
    };
    let body: BodyInit | undefined;
    if (ro.form) body = ro.form;
    else if (ro.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(ro.body);
    }
    let res: Response;
    try {
      res = await doFetch(`${base}${path}${toQuery(ro.query)}`, { method, headers, body });
    } catch (e) {
      throw new CloudflareError('network', e instanceof Error ? e.message : String(e), null);
    }
    const text = await res.text();
    let json: { success?: unknown; errors?: unknown; messages?: unknown; result?: unknown; result_info?: unknown } | null = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const errors = asMessages(json?.errors);
    const retryAfter = Number(res.headers.get('retry-after')) || null;
    if (!res.ok || !json || json.success === false) {
      const status = res.ok ? 400 : res.status;
      const message = errors[0]?.message || (json ? `HTTP ${res.status}` : `HTTP ${res.status}: not a Cloudflare API response`);
      throw new CloudflareError(classify(status, errors), message, res.status, errors, retryAfter);
    }
    return {
      result: json.result as T,
      resultInfo: (json.result_info as ResultInfo | undefined) ?? null,
      messages: asMessages(json.messages),
    };
  }

  return {
    request,
    async get<T>(path: string, query?: Query) {
      return (await request<T>('GET', path, { query })).result;
    },
    async send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
      return (await request<T>(method, path, { body })).result;
    },
    async pages<T>(path: string, query: Query = {}, maxPages = 20) {
      const out: T[] = [];
      for (let page = 1; page <= maxPages; page++) {
        const { result, resultInfo } = await request<T[]>('GET', path, { query: { per_page: 50, ...query, page } });
        out.push(...(result ?? []));
        const total = resultInfo?.total_pages;
        if (!result?.length || (total !== undefined ? page >= total : result.length < Number(resultInfo?.per_page ?? 50))) break;
      }
      return out;
    },
  };
}
