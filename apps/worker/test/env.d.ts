import type { D1Migration } from '@cloudflare/vitest-plugin';

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** apps/worker/wrangler.jsonc as text (vitest.config.ts). */
      TEST_WRANGLER_CONFIG: string;
    }
  }
}
export {};
