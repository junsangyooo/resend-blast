import { createHash } from 'node:crypto';
import { createClient, type ApiClient } from '@email-blast/api';
import type { HostDeps } from './deps.ts';
import { notConfigured } from './http.ts';
import { SECRET, STATE } from './keys.ts';

export interface WorkerConnection {
  url: string;
  token: string;
}

/** The connected Worker, or null before setup. */
export async function workerConnection(deps: HostDeps): Promise<WorkerConnection | null> {
  if (deps.worker) return deps.worker;
  const [url, token] = await Promise.all([deps.state.get(STATE.workerUrl), deps.secrets.get(SECRET.workerToken)]);
  return url && token ? { url, token } : null;
}

/** Fingerprint of a token (never stored itself in state): enough to tell whether the refused one is still in use. */
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 16);
const refusedSeen = new WeakMap<HostDeps, string | null>();

async function refusedPrint(deps: HostDeps): Promise<string | null> {
  if (refusedSeen.has(deps)) return refusedSeen.get(deps)!;
  const v = await deps.state.get(STATE.deviceRevoked);
  refusedSeen.set(deps, v);
  return v;
}

/**
 * Whether the Worker refused (401) the token this device still uses: the screens show "device disconnected".
 * A token replaced since (Reconnect, a new WORKER_TOKEN) is not the refused one, so the state ends by itself.
 */
export async function deviceRevoked(deps: HostDeps): Promise<boolean> {
  const refused = await refusedPrint(deps);
  if (!refused) return false;
  const token = deps.worker?.token ?? (await deps.secrets.get(SECRET.workerToken));
  return !!token && fingerprint(token) === refused;
}

/**
 * Remember how the Worker answered `token`: 401 = refused (revoked or replaced elsewhere), anything else = accepted.
 * Written only when it changes, so the proxy's polling costs no state writes.
 */
export async function noteTokenAnswer(deps: HostDeps, status: number, token: string): Promise<void> {
  const refused = await refusedPrint(deps);
  if (status === 401) {
    const print = fingerprint(token);
    if (refused === print) return;
    refusedSeen.set(deps, print);
    await deps.state.set(STATE.deviceRevoked, print);
  } else if (refused !== null) {
    refusedSeen.set(deps, null);
    await deps.state.delete(STATE.deviceRevoked);
  }
}

export function userAgent(deps: HostDeps): string {
  return `email-blast/${deps.version} (${deps.mode}; ${deps.platform})`;
}

/** The connected Worker, or 409 not_configured before setup. */
export async function requireConnection(deps: HostDeps): Promise<WorkerConnection> {
  const conn = await workerConnection(deps);
  if (!conn) throw notConfigured('Setup is not finished');
  return conn;
}

function clientFor(deps: HostDeps, conn: WorkerConnection): ApiClient {
  return createClient({ baseUrl: conn.url, token: conn.token, headers: { 'User-Agent': userAgent(deps) }, fetch: deps.fetch });
}

/** Typed Worker client for the host's own calls (limits refresh, settings, AI context). */
export async function workerClient(deps: HostDeps): Promise<ApiClient | null> {
  const conn = await workerConnection(deps);
  return conn ? clientFor(deps, conn) : null;
}

/** The same client, or 409 not_configured before setup. */
export async function requireWorker(deps: HostDeps): Promise<ApiClient> {
  return clientFor(deps, await requireConnection(deps));
}
