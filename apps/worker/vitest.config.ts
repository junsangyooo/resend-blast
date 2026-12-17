import { readFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(__dirname, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          // test/cron.test.ts compares the triggers in wrangler.jsonc with @email-blast/core/crons.
          bindings: { TEST_MIGRATIONS: migrations, TEST_WRANGLER_CONFIG: readFileSync(path.join(__dirname, 'wrangler.jsonc'), 'utf8') },
        },
      }),
    ],
    test: {
      setupFiles: ['./test/apply-migrations.ts'],
    },
  };
});
