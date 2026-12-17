/** D1 over REST: find or create the database, run SQL, and apply migrations the way wrangler does. */
import type { Cloudflare } from './client.ts';

export interface D1Database {
  uuid: string;
  name: string;
}

export interface D1Statement {
  sql: string;
  params?: (string | number | null)[];
}

export interface D1Result<Row = Record<string, unknown>> {
  results: Row[];
  success: boolean;
  meta?: { changes?: number; last_row_id?: number; rows_read?: number; rows_written?: number };
}

export async function findDatabase(cf: Cloudflare, accountId: string, name: string): Promise<D1Database | null> {
  const rows = await cf.pages<D1Database>(`/accounts/${accountId}/d1/database`, { name });
  const hit = rows.find((d) => d.name === name);
  return hit ? { uuid: hit.uuid, name: hit.name } : null;
}

export async function createDatabase(cf: Cloudflare, accountId: string, name: string): Promise<D1Database> {
  const d = await cf.send<D1Database>('POST', `/accounts/${accountId}/d1/database`, { name });
  return { uuid: d.uuid, name: d.name };
}

/** Returns the database and whether it was created now. */
export async function ensureDatabase(cf: Cloudflare, accountId: string, name: string): Promise<{ db: D1Database; created: boolean }> {
  const found = await findDatabase(cf, accountId, name);
  if (found) return { db: found, created: false };
  return { db: await createDatabase(cf, accountId, name), created: true };
}

/**
 * Run SQL. One statement with params, several statements joined by semicolons (no params), or a batch of
 * statements. D1 returns one result per statement. Transaction control (BEGIN/COMMIT) is refused by D1.
 */
export async function query<Row = Record<string, unknown>>(
  cf: Cloudflare,
  accountId: string,
  databaseId: string,
  input: D1Statement | { batch: D1Statement[] },
): Promise<D1Result<Row>[]> {
  const body = 'batch' in input ? { batch: input.batch.map((s) => ({ sql: s.sql, params: s.params ?? [] })) } : { sql: input.sql, ...(input.params?.length ? { params: input.params } : {}) };
  return cf.send<D1Result<Row>[]>('POST', `/accounts/${accountId}/d1/database/${databaseId}/query`, body);
}

export interface Migration {
  /** File name, e.g. 0001_init.sql (the key in d1_migrations). */
  name: string;
  sql: string;
}

/** The table wrangler keeps applied migrations in (`wrangler d1 migrations apply` reads the same rows). */
export const MIGRATIONS_TABLE_SQL =
  'CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);';

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Apply migrations not yet recorded in d1_migrations, in name order. Like wrangler: each file is one /query
 * call with its INSERT INTO d1_migrations appended, and CRLF normalised to LF (D1 splits statements on `;`
 * and mishandles CRLF inside triggers). Returns the names applied now.
 */
export async function applyMigrations(cf: Cloudflare, accountId: string, databaseId: string, migrations: Migration[]): Promise<string[]> {
  await query(cf, accountId, databaseId, { sql: MIGRATIONS_TABLE_SQL });
  const [applied] = await query<{ name: string }>(cf, accountId, databaseId, { sql: 'SELECT name FROM d1_migrations ORDER BY id' });
  const done = new Set((applied?.results ?? []).map((r) => r.name));
  const todo = [...migrations].sort((a, b) => a.name.localeCompare(b.name)).filter((m) => !done.has(m.name));
  for (const m of todo) {
    const sql = m.sql.replace(/\r\n?/g, '\n').trimEnd();
    await query(cf, accountId, databaseId, {
      sql: `${sql}${sql.endsWith(';') ? '' : ';'}\nINSERT INTO d1_migrations (name) values (${sqlString(m.name)});`,
    });
  }
  return todo.map((m) => m.name);
}
