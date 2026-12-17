import type { Context } from 'hono';
import type { HostDeps } from './deps.ts';
import { HostError } from './http.ts';
import { noteTokenAnswer, requireConnection, userAgent } from './worker.ts';

/** If-None-Match / ETag: the sidebar's poll gets 304 with no body while the counts are unchanged. */
const PASS_REQUEST = ['content-type', 'accept', 'if-none-match'];
const PASS_RESPONSE = ['content-type', 'content-length', 'content-disposition', 'cache-control', 'etag'];

/**
 * /api/* → the Worker with the stored token. Only a few headers cross in either direction:
 * the screen's cookies and any Authorization it sends never reach the Worker. A 401 means the Worker no longer
 * accepts this device's token: /app-config then reports `deviceRevoked`.
 */
export async function proxyToWorker(c: Context, deps: HostDeps): Promise<Response> {
  const conn = await requireConnection(deps);
  const url = new URL(c.req.url);
  const headers = new Headers({ Authorization: `Bearer ${conn.token}`, 'User-Agent': userAgent(deps) });
  for (const h of PASS_REQUEST) {
    const v = c.req.header(h);
    if (v) headers.set(h, v);
  }
  const method = c.req.method;
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${conn.url.replace(/\/+$/, '')}${url.pathname}${url.search}`, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : await c.req.arrayBuffer(),
    });
  } catch {
    throw new HostError('upstream', 'Worker unreachable', 502, 'offline');
  }
  await noteTokenAnswer(deps, res.status, conn.token);
  const out = new Headers();
  for (const h of PASS_RESPONSE) {
    const v = res.headers.get(h);
    if (v) out.set(h, v);
  }
  // A 304 has no body (and a Response with one would throw).
  return new Response(res.status === 304 ? null : res.body, { status: res.status, headers: out });
}
