/**
 * The Worker the app ships: `deps.resources.workerDir` holds `worker.json` (name, main, compatibility date
 * and flags, version — generated from wrangler.jsonc at build time) and the bundled `index.js`;
 * `deps.resources.migrationsDir` holds the D1 migrations (same file names as apps/worker/migrations).
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Migration, WorkerModule } from '@email-blast/cloudflare';
import type { HostDeps } from '../deps.ts';

export class BundleError extends Error {
  override name = 'BundleError';
}

export interface WorkerManifest {
  name: string;
  main: string;
  compatibility_date: string;
  compatibility_flags: string[];
  version: string;
  observability?: { enabled: boolean };
}

/** Cloudflare names for the account's resources, derived from the script name like wrangler.jsonc. */
export interface ResourceNames {
  script: string;
  database: string;
  bucket: string;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

export async function readManifest(workerDir: string): Promise<WorkerManifest> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(workerDir, 'worker.json'), 'utf8'));
  } catch (e) {
    throw new BundleError(`worker.json unreadable: ${(e as Error).message}`);
  }
  const m = raw as Partial<WorkerManifest>;
  if (typeof m.name !== 'string' || !NAME.test(m.name)) throw new BundleError('worker.json: bad name');
  if (typeof m.main !== 'string' || !/^[\w./-]+\.m?js$/.test(m.main) || m.main.includes('..')) throw new BundleError('worker.json: bad main');
  if (typeof m.compatibility_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(m.compatibility_date)) throw new BundleError('worker.json: bad compatibility_date');
  const flags = m.compatibility_flags ?? [];
  if (!Array.isArray(flags) || flags.some((f) => typeof f !== 'string')) throw new BundleError('worker.json: bad compatibility_flags');
  if (typeof m.version !== 'string' || !m.version) throw new BundleError('worker.json: bad version');
  return {
    name: m.name,
    main: m.main,
    compatibility_date: m.compatibility_date,
    compatibility_flags: flags,
    version: m.version,
    ...(m.observability && typeof m.observability.enabled === 'boolean' ? { observability: { enabled: m.observability.enabled } } : {}),
  };
}

export function resourceNames(m: Pick<WorkerManifest, 'name'>): ResourceNames {
  return { script: m.name, database: m.name, bucket: `${m.name}-raw` };
}

export async function names(deps: HostDeps): Promise<ResourceNames> {
  return resourceNames(await readManifest(deps.resources.workerDir));
}

export interface WorkerBundle {
  manifest: WorkerManifest;
  modules: WorkerModule[];
}

/** The manifest and the main module (the bundle is one ES module from `wrangler deploy --dry-run`). */
export async function loadWorkerBundle(workerDir: string): Promise<WorkerBundle> {
  const manifest = await readManifest(workerDir);
  let content: Uint8Array;
  try {
    content = await readFile(join(workerDir, manifest.main));
  } catch (e) {
    throw new BundleError(`${manifest.main} unreadable: ${(e as Error).message}`);
  }
  if (content.byteLength === 0) throw new BundleError(`${manifest.main} is empty`);
  return { manifest, modules: [{ name: manifest.main, content, type: 'application/javascript+module' }] };
}

export async function loadMigrations(migrationsDir: string): Promise<Migration[]> {
  let files: string[];
  try {
    files = (await readdir(migrationsDir)).filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f)).sort();
  } catch (e) {
    throw new BundleError(`migrations unreadable: ${(e as Error).message}`);
  }
  if (!files.length) throw new BundleError('no migrations');
  return Promise.all(files.map(async (name) => ({ name, sql: await readFile(join(migrationsDir, name), 'utf8') })));
}
