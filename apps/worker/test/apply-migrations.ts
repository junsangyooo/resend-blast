import { applyD1Migrations, env } from 'cloudflare:test';
import { beforeEach } from 'vitest';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Storage is shared across tests in a file: start every test from empty tables and bucket, with one
// device token (helpers.ts TOKEN = 'test-token') registered the way setup registers an installed app.
beforeEach(async () => {
  await env.DB.batch([
    ...['attachments', 'messages', 'threads', 'addresses', 'domains', 'api_tokens', 'audit_log', 'settings'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
    env.DB.prepare(
      `INSERT INTO api_tokens (id, name, kind, token_hash, scopes, created_at)
       VALUES ('device-test', 'Test device', 'device', '4c5dc9b7708905f77f5e5d16316b5dfb425e68cb326dcd55a860e90a7707031e', '["admin"]', '2026-01-01T00:00:00.000Z')`,
    ),
  ]);
  const listed = await env.RAW.list();
  if (listed.objects.length) await env.RAW.delete(listed.objects.map((o) => o.key));
});
