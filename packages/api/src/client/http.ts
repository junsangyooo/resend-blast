import type { ApiErrorBody, ApiErrorCode, ApiErrorDetail } from '../types/common.ts';
import type { AlertCode } from '../types/notify.ts';

/** Error from the Worker or the host. `network` means the request never got an answer. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode | 'network',
    message: string,
    readonly status: number | null,
    readonly alert: AlertCode | null = null,
    readonly detail: ApiErrorDetail | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ClientOptions {
  /** '' for same-origin (screens: the host proxies /api and serves /host). A Worker URL for agents. */
  baseUrl: string;
  /** Bearer token. Screens pass none: the host adds it. */
  token?: string;
  /** Extra headers on every call (the host sends its own User-Agent: workers.dev refuses default library ones). */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

export type Query = Record<string, string | number | boolean | undefined | null>;

export function toQuery(q: Query = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    p.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** A conditional GET: `changed: false` when the answer still has the ETag the caller sent (304, no body). */
export type Conditional<T> = { changed: true; data: T; etag: string | null } | { changed: false; etag: string };

export interface Http {
  json<T>(path: string, init?: { method?: string; body?: unknown; query?: Query; signal?: AbortSignal }): Promise<T>;
  /** GET with If-None-Match: a poll whose answer has not changed costs no body (and no parse). */
  conditional<T>(path: string, etag: string | null): Promise<Conditional<T>>;
  blob(path: string): Promise<Blob>;
  /** Raw response for streams (NDJSON). Throws ApiError on non-2xx. */
  stream(path: string, body: unknown, signal?: AbortSignal): Promise<Response>;
}

export function createHttp(opts: ClientOptions): Http {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  const auth: Record<string, string> = { ...(opts.headers ?? {}), ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) };

  async function send(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, { ...init, headers: { ...auth, ...(init.headers ?? {}) } });
    } catch (e) {
      throw new ApiError('network', e instanceof Error ? e.message : String(e), null);
    }
    if (!res.ok && res.status !== 304) {
      let code: ApiErrorCode =
        res.status === 401 ? 'unauthorized' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found' : 'internal';
      let message = res.statusText;
      let alert: AlertCode | null = null;
      let detail: ApiErrorDetail | null = null;
      try {
        const body = (await res.json()) as ApiErrorBody;
        code = body.error.code;
        message = body.error.message;
        alert = body.error.alert ?? null;
        detail = body.error.detail ?? null;
      } catch {
        /* non-JSON error body */
      }
      throw new ApiError(code, message, res.status, alert, detail);
    }
    return res;
  }

  return {
    async json<T>(path: string, init: { method?: string; body?: unknown; query?: Query; signal?: AbortSignal } = {}) {
      const res = await send(`${path}${toQuery(init.query)}`, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: init.body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: init.signal,
      });
      return (res.status === 204 ? undefined : await res.json()) as T;
    },
    async conditional<T>(path: string, etag: string | null): Promise<Conditional<T>> {
      const res = await send(path, { method: 'GET', headers: { Accept: 'application/json', ...(etag ? { 'If-None-Match': etag } : {}) } });
      if (res.status === 304) return { changed: false, etag: res.headers.get('etag') ?? etag ?? '' };
      return { changed: true, data: (await res.json()) as T, etag: res.headers.get('etag') };
    },
    async blob(path: string) {
      return (await send(path, { method: 'GET' })).blob();
    },
    stream(path: string, body: unknown, signal?: AbortSignal) {
      return send(path, {
        method: 'POST',
        headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    },
  };
}

/** Read an NDJSON response line by line. */
export async function* readNdjson<T>(res: Response): AsyncIterable<T> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield JSON.parse(line) as T;
    }
  }
  if (buf.trim()) yield JSON.parse(buf) as T;
}

export const enc = encodeURIComponent;
