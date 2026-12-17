/** Worker script upload, secrets, workers.dev and cron triggers. */
import type { Cloudflare } from './client.ts';
import { CloudflareError, isCloudflareError } from './errors.ts';

export interface WorkerModule {
  /** Module path; also the multipart part name and filename (must match `mainModule` for the entry). */
  name: string;
  content: string | Uint8Array;
  type: 'application/javascript+module' | 'text/javascript+module' | 'application/source-map' | 'application/wasm' | 'text/plain' | 'application/octet-stream';
}

export type WorkerBinding =
  | { type: 'd1'; name: string; database_id: string }
  | { type: 'r2_bucket'; name: string; bucket_name: string }
  | { type: 'plain_text'; name: string; text: string }
  | { type: 'send_email'; name: string };

export interface WorkerUpload {
  scriptName: string;
  mainModule: string;
  modules: WorkerModule[];
  compatibilityDate: string;
  compatibilityFlags: string[];
  bindings: WorkerBinding[];
  observability?: { enabled: boolean };
}

export interface UploadedWorker {
  id: string;
  etag?: string;
  handlers?: string[];
}

/** Secret bindings survive every re-upload (`keep_bindings`), like `wrangler deploy`. */
export const KEEP_BINDINGS = ['secret_text', 'secret_key'] as const;

export function uploadMetadata(u: WorkerUpload) {
  return {
    main_module: u.mainModule,
    compatibility_date: u.compatibilityDate,
    compatibility_flags: u.compatibilityFlags,
    bindings: u.bindings,
    keep_bindings: [...KEEP_BINDINGS],
    ...(u.observability ? { observability: u.observability } : {}),
  };
}

/** PUT the script as ES modules (multipart). Creates or updates, and deploys at once. */
export async function uploadWorker(cf: Cloudflare, accountId: string, u: WorkerUpload): Promise<UploadedWorker> {
  if (!u.modules.some((m) => m.name === u.mainModule)) throw new Error(`uploadWorker: main module ${u.mainModule} is not among the modules`);
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(uploadMetadata(u))], { type: 'application/json' }));
  for (const m of u.modules) form.append(m.name, new Blob([m.content as BlobPart], { type: m.type }), m.name);
  const { result } = await cf.request<UploadedWorker>('PUT', `/accounts/${accountId}/workers/scripts/${u.scriptName}`, { form });
  return result;
}

const scriptPath = (accountId: string, script: string) => `/accounts/${accountId}/workers/scripts/${script}`;

/**
 * The deployed script's APP_VERSION (its plain-text binding), or null when there is no script or no such binding.
 * Another device on a newer version may have deployed it: an older install must not replace it.
 */
export async function scriptVersion(cf: Cloudflare, accountId: string, script: string): Promise<string | null> {
  try {
    const s = await cf.get<{ bindings?: { type: string; name: string; text?: string }[] } | null>(`${scriptPath(accountId, script)}/settings`);
    const b = s?.bindings?.find((x) => x.type === 'plain_text' && x.name === 'APP_VERSION');
    return typeof b?.text === 'string' ? b.text : null;
  } catch (e) {
    // No such script: 404 with 10007 (the code Cloudflare also uses for a missing workers.dev subdomain).
    if (isCloudflareError(e) && e.status === 404) return null;
    throw e;
  }
}

/** Names of the script's secrets (values are never returned). */
export async function listSecrets(cf: Cloudflare, accountId: string, script: string): Promise<string[]> {
  const rows = await cf.get<{ name: string; type: string }[]>(`${scriptPath(accountId, script)}/secrets`);
  return (rows ?? []).map((r) => r.name);
}

export async function putSecret(cf: Cloudflare, accountId: string, script: string, name: string, text: string): Promise<void> {
  await cf.send('PUT', `${scriptPath(accountId, script)}/secrets`, { name, text, type: 'secret_text' });
}

/** Delete one secret. Already gone counts as done. */
export async function deleteSecret(cf: Cloudflare, accountId: string, script: string, name: string): Promise<void> {
  try {
    await cf.send('DELETE', `${scriptPath(accountId, script)}/secrets/${encodeURIComponent(name)}`);
  } catch (e) {
    if (!isCloudflareError(e, 'not_found')) throw e;
  }
}

/** The account's workers.dev subdomain, or null when it has none yet (10007). */
export async function getAccountSubdomain(cf: Cloudflare, accountId: string): Promise<string | null> {
  try {
    const r = await cf.get<{ subdomain: string }>(`/accounts/${accountId}/workers/subdomain`);
    return r?.subdomain || null;
  } catch (e) {
    if (isCloudflareError(e, 'subdomain_missing') || isCloudflareError(e, 'not_found')) return null;
    throw e;
  }
}

/** Create the account's workers.dev subdomain. Throws `subdomain_unavailable` (10031) when the name is taken. */
export async function createAccountSubdomain(cf: Cloudflare, accountId: string, subdomain: string): Promise<string> {
  const r = await cf.send<{ subdomain: string }>('PUT', `/accounts/${accountId}/workers/subdomain`, { subdomain });
  return r?.subdomain ?? subdomain;
}

/**
 * Get the account subdomain, or create one from `candidates` (first free name wins). Returns the name and
 * whether it was created now.
 */
export async function ensureAccountSubdomain(cf: Cloudflare, accountId: string, candidates: string[]): Promise<{ subdomain: string; created: boolean }> {
  const existing = await getAccountSubdomain(cf, accountId);
  if (existing) return { subdomain: existing, created: false };
  let last: unknown = new CloudflareError('subdomain_unavailable', 'No workers.dev name candidates', null);
  for (const name of candidates) {
    try {
      return { subdomain: await createAccountSubdomain(cf, accountId, name), created: true };
    } catch (e) {
      if (!isCloudflareError(e, 'subdomain_unavailable')) throw e;
      last = e;
    }
  }
  throw last;
}

export async function getScriptSubdomain(cf: Cloudflare, accountId: string, script: string): Promise<{ enabled: boolean }> {
  return cf.get<{ enabled: boolean }>(`${scriptPath(accountId, script)}/subdomain`);
}

/** Serve the script on <script>.<subdomain>.workers.dev (previews off). */
export async function enableScriptSubdomain(cf: Cloudflare, accountId: string, script: string): Promise<void> {
  await cf.send('POST', `${scriptPath(accountId, script)}/subdomain`, { enabled: true, previews_enabled: false });
}

export const workersDevUrl = (script: string, subdomain: string) => `https://${script}.${subdomain}.workers.dev`;

export async function getSchedules(cf: Cloudflare, accountId: string, script: string): Promise<string[]> {
  const r = await cf.get<{ schedules: { cron: string }[] }>(`${scriptPath(accountId, script)}/schedules`);
  return (r?.schedules ?? []).map((s) => s.cron);
}

/** Replace every cron trigger of the script (the body is a bare array). */
export async function putSchedules(cf: Cloudflare, accountId: string, script: string, crons: string[]): Promise<void> {
  await cf.send('PUT', `${scriptPath(accountId, script)}/schedules`, crons.map((cron) => ({ cron })));
}
