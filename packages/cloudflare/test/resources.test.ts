import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyMigrations,
  createCloudflare,
  deleteSecret,
  enableScriptSubdomain,
  ensureAccountSubdomain,
  ensureBucket,
  ensureDatabase,
  getSchedules,
  listSecrets,
  putSchedules,
  putSecret,
  query,
  scriptVersion,
  uploadWorker,
  workersDevUrl,
  type WorkerUpload,
} from '../src/index.ts';
import { createFakeCloudflare, UA } from './fake-cloudflare.ts';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../../apps/worker/migrations');
const migrations = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .map((name) => ({ name, sql: readFileSync(join(MIGRATIONS_DIR, name), 'utf8') }));

function setup() {
  const fake = createFakeCloudflare();
  return { fake, cf: createCloudflare({ token: fake.state.token, userAgent: UA, fetch: fake.fetch }) };
}

describe('D1', () => {
  it('creates the database once and reuses it', async () => {
    const { fake, cf } = setup();
    const first = await ensureDatabase(cf, 'acc1', 'email-blast');
    const again = await ensureDatabase(cf, 'acc1', 'email-blast');
    expect(first.created).toBe(true);
    expect(again).toEqual({ db: first.db, created: false });
    expect(fake.calls(/d1\/database$/, 'POST')).toHaveLength(1);
    expect(fake.calls(/d1\/database$/, 'POST')[0].body).toEqual({ name: 'email-blast' });
  });

  it('applies the Worker migrations like wrangler and records them in d1_migrations', async () => {
    const { fake, cf } = setup();
    const { db } = await ensureDatabase(cf, 'acc1', 'email-blast');
    expect(await applyMigrations(cf, 'acc1', db.uuid, migrations)).toEqual(migrations.map((m) => m.name).sort());
    const sqlite = fake.database('email-blast')!;
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(['d1_migrations', 'domains', 'addresses', 'settings', 'messages', 'audit_log']));
    expect(sqlite.prepare('SELECT name FROM d1_migrations').all().map((r) => r.name)).toEqual(migrations.map((m) => m.name).sort());
    const applyCall = fake.calls(/\/query$/).find((r) => String((r.body as { sql: string }).sql).includes('CREATE TABLE IF NOT EXISTS domains'))!;
    expect((applyCall.body as { sql: string }).sql).toMatch(/INSERT INTO d1_migrations \(name\) values \('0001_init\.sql'\);$/);
    // Second run: nothing left to apply.
    expect(await applyMigrations(cf, 'acc1', db.uuid, migrations)).toEqual([]);
  });

  it('normalises CRLF and runs parameterised and batch queries', async () => {
    const { fake, cf } = setup();
    const { db } = await ensureDatabase(cf, 'acc1', 'email-blast');
    await applyMigrations(cf, 'acc1', db.uuid, [{ name: '0001_t.sql', sql: 'CREATE TABLE t (a TEXT);\r\nCREATE INDEX t_a ON t (a);\r\n' }]);
    const sent = fake.calls(/\/query$/).map((r) => (r.body as { sql: string }).sql).find((s) => s.includes('CREATE TABLE t'))!;
    expect(sent).not.toContain('\r');
    await query(cf, 'acc1', db.uuid, { batch: [{ sql: 'INSERT INTO t (a) VALUES (?)', params: ["it's"] }, { sql: 'INSERT INTO t (a) VALUES (?)', params: ['b'] }] });
    const [res] = await query<{ a: string }>(cf, 'acc1', db.uuid, { sql: 'SELECT a FROM t WHERE a = ?', params: ["it's"] });
    expect(res.results).toEqual([{ a: "it's" }]);
  });
});

describe('R2', () => {
  it('creates the bucket once', async () => {
    const { fake, cf } = setup();
    expect(await ensureBucket(cf, 'acc1', 'email-blast-raw')).toEqual({ created: true });
    expect(await ensureBucket(cf, 'acc1', 'email-blast-raw')).toEqual({ created: false });
    expect(fake.calls(/r2\/buckets$/, 'POST')[0].body).toEqual({ name: 'email-blast-raw' });
  });

  it('fails with r2_not_entitled when R2 is not enabled on the account', async () => {
    const { fake, cf } = setup();
    fake.state.r2Enabled.clear();
    await expect(ensureBucket(cf, 'acc1', 'email-blast-raw')).rejects.toMatchObject({ kind: 'r2_not_entitled', status: 403 });
  });
});

describe('Workers', () => {
  const upload: WorkerUpload = {
    scriptName: 'email-blast',
    mainModule: 'index.js',
    modules: [{ name: 'index.js', content: 'export default { fetch() { return new Response("ok"); } };', type: 'application/javascript+module' }],
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    bindings: [
      { type: 'd1', name: 'DB', database_id: 'db-1' },
      { type: 'r2_bucket', name: 'RAW', bucket_name: 'email-blast-raw' },
      { type: 'send_email', name: 'EMAIL' },
      { type: 'plain_text', name: 'APP_VERSION', text: '1.2.3' },
    ],
  };

  it('uploads ES modules as multipart with bindings and keep_bindings', async () => {
    const { fake, cf } = setup();
    await uploadWorker(cf, 'acc1', upload);
    const [call] = fake.calls(/workers\/scripts\/email-blast$/, 'PUT');
    const body = call.body as { metadata: Record<string, unknown>; parts: Record<string, { type: string; text: string }> };
    expect(body.metadata).toEqual({
      main_module: 'index.js',
      compatibility_date: '2026-12-01',
      compatibility_flags: ['nodejs_compat'],
      bindings: upload.bindings,
      keep_bindings: ['secret_text', 'secret_key'],
    });
    expect(body.parts['index.js'].type).toBe('application/javascript+module');
    expect(body.parts['index.js'].text).toContain('export default');
    expect(new Headers(call.headers).get('content-type')).toBeNull();
  });

  it('reads the deployed APP_VERSION from the script settings; no script is null', async () => {
    const { fake, cf } = setup();
    expect(await scriptVersion(cf, 'acc1', 'email-blast')).toBeNull();
    await uploadWorker(cf, 'acc1', upload);
    expect(await scriptVersion(cf, 'acc1', 'email-blast')).toBe('1.2.3');
    expect(fake.calls(/workers\/scripts\/email-blast\/settings$/, 'GET')).toHaveLength(2);
    await uploadWorker(cf, 'acc1', { ...upload, bindings: upload.bindings.filter((b) => b.name !== 'APP_VERSION') });
    expect(await scriptVersion(cf, 'acc1', 'email-blast')).toBeNull();
  });

  it('refuses an upload whose main module is missing', async () => {
    const { cf } = setup();
    await expect(uploadWorker(cf, 'acc1', { ...upload, mainModule: 'worker.js' })).rejects.toThrow(/main module/);
  });

  it('puts, lists and deletes secrets; secrets survive a re-upload', async () => {
    const { fake, cf } = setup();
    await uploadWorker(cf, 'acc1', upload);
    await putSecret(cf, 'acc1', 'email-blast', 'UNSUBSCRIBE_SECRET', 's3cret');
    expect(fake.calls(/secrets$/, 'PUT')[0].body).toEqual({ name: 'UNSUBSCRIBE_SECRET', text: 's3cret', type: 'secret_text' });
    await uploadWorker(cf, 'acc1', upload);
    expect(await listSecrets(cf, 'acc1', 'email-blast')).toEqual(['UNSUBSCRIBE_SECRET']);
    await deleteSecret(cf, 'acc1', 'email-blast', 'UNSUBSCRIBE_SECRET');
    await deleteSecret(cf, 'acc1', 'email-blast', 'UNSUBSCRIBE_SECRET');
    expect(await listSecrets(cf, 'acc1', 'email-blast')).toEqual([]);
  });

  it('creates the workers.dev subdomain from the first free candidate and enables the script', async () => {
    const { fake, cf } = setup();
    await uploadWorker(cf, 'acc1', upload);
    fake.state.takenSubdomains.add('example-com');
    expect(await ensureAccountSubdomain(cf, 'acc1', ['example-com', 'example-com-2'])).toEqual({ subdomain: 'example-com-2', created: true });
    expect(await ensureAccountSubdomain(cf, 'acc1', ['other'])).toEqual({ subdomain: 'example-com-2', created: false });
    expect(fake.calls(/workers\/subdomain$/, 'PUT').map((r) => r.body)).toEqual([{ subdomain: 'example-com' }, { subdomain: 'example-com-2' }]);
    await enableScriptSubdomain(cf, 'acc1', 'email-blast');
    expect(fake.calls(/scripts\/email-blast\/subdomain$/, 'POST')[0].body).toEqual({ enabled: true, previews_enabled: false });
    expect(workersDevUrl('email-blast', 'example-com-2')).toBe('https://email-blast.example-com-2.workers.dev');
  });

  it('fails with subdomain_unavailable when every candidate is taken', async () => {
    const { fake, cf } = setup();
    fake.state.takenSubdomains.add('a');
    await expect(ensureAccountSubdomain(cf, 'acc1', ['a'])).rejects.toMatchObject({ kind: 'subdomain_unavailable' });
  });

  it('replaces cron triggers with a bare array', async () => {
    const { fake, cf } = setup();
    await uploadWorker(cf, 'acc1', upload);
    await putSchedules(cf, 'acc1', 'email-blast', ['* * * * *']);
    expect(fake.calls(/schedules$/, 'PUT')[0].body).toEqual([{ cron: '* * * * *' }]);
    expect(await getSchedules(cf, 'acc1', 'email-blast')).toEqual(['* * * * *']);
  });
});
