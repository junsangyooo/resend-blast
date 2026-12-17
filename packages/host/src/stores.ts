import { readFile } from 'node:fs/promises';
import { writePrivateFile } from '@email-blast/agent';
import type { KeyValueStore } from './deps.ts';

/**
 * A JSON file of key → value. Writes go to a temp file then rename (no half-written file; see writePrivateFile).
 * `encode`/`decode` wrap the whole file: the desktop passes Electron safeStorage; the server writes plain
 * JSON with mode 0600 (readable only by the service user).
 */
export interface FileCodec {
  encode(s: string): Buffer | Promise<Buffer>;
  decode(b: Buffer): string | Promise<string>;
}

export function fileStore(path: string, codec?: FileCodec): KeyValueStore {
  let cache: Record<string, string> | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  async function load(): Promise<Record<string, string>> {
    if (cache) return cache;
    try {
      const buf = await readFile(path);
      cache = JSON.parse(codec ? await codec.decode(buf) : buf.toString('utf8')) as Record<string, string>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      cache = {};
    }
    return cache;
  }

  async function save(data: Record<string, string>) {
    const text = JSON.stringify(data);
    await writePrivateFile(path, codec ? await codec.encode(text) : text);
  }

  /** Serialize writes so two quick sets never lose one. */
  function update(fn: (d: Record<string, string>) => void): Promise<void> {
    const next = chain.then(async () => {
      const d = { ...(await load()) };
      fn(d);
      await save(d);
      cache = d;
    });
    chain = next.catch(() => undefined);
    return next;
  }

  return {
    async get(key) {
      return (await load())[key] ?? null;
    },
    set(key, value) {
      return update((d) => {
        d[key] = value;
      });
    },
    delete(key) {
      return update((d) => {
        delete d[key];
      });
    },
  };
}
