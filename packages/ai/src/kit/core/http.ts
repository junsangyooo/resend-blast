// fetch 감싸기: 시간 제한, 오류 분류, 주소 잇기.
// 의존: ./errors.ts

import { ApiError, classify } from './errors.ts';

export const DEFAULT_TIMEOUT_MS = 600_000;

export function joinUrl(base: string, path: string, query?: Record<string, string>): string {
  const url = `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  if (!query || !Object.keys(query).length) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams(query)}`;
}

export interface HttpInit {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  /** 객체는 JSON, URLSearchParams 는 폼(OAuth 토큰 주소 등)으로 보낸다 */
  body?: unknown;
  signal?: AbortSignal;
  timeout_ms?: number;
}

/** 2xx 가 아니면 ApiError 를 던진다. 스트리밍이면 body 를 그대로 읽으면 된다. */
export async function send(url: string, init: HttpInit): Promise<Response> {
  const timeout = AbortSignal.timeout(init.timeout_ms ?? DEFAULT_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const form = init.body instanceof URLSearchParams;
  const contentType = init.body === undefined ? undefined : form ? 'application/x-www-form-urlencoded' : 'application/json';
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: contentType ? { 'content-type': contentType, ...init.headers } : init.headers,
      body: init.body === undefined ? undefined : form ? (init.body as URLSearchParams) : JSON.stringify(init.body),
      signal,
    });
  } catch (e: any) {
    if (timeout.aborted) throw new ApiError('timeout', `시간 초과 (${init.timeout_ms ?? DEFAULT_TIMEOUT_MS}ms)`, { raw: e });
    if (init.signal?.aborted) throw e;
    throw new ApiError('network', e?.message ?? String(e), { raw: e });
  }
  if (!res.ok) throw classify(res.status, await res.text().catch(() => ''), res.headers);
  return res;
}
