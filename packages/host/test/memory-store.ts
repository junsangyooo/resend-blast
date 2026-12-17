import type { KeyValueStore } from '../src/deps.ts';

/** In-memory KeyValueStore for tests (host tests and apps/server tests through @email-blast/host/testing). */
export function memoryStore(initial: Record<string, string> = {}): KeyValueStore {
  const d = { ...initial };
  return {
    async get(k) {
      return d[k] ?? null;
    },
    async set(k, v) {
      d[k] = v;
    },
    async delete(k) {
      delete d[k];
    },
  };
}
