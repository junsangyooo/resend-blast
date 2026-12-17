import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { isHostPath, serveUi } from '../src/static.ts';

let parent: string;
let root: string;

beforeAll(async () => {
  parent = await mkdtemp(join(tmpdir(), 'eb-ui-'));
  root = join(parent, 'ui');
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'index.html'), '<!doctype html><title>shell</title>');
  await writeFile(join(root, 'assets', 'app-1a2b.js'), 'console.log(1)');
  await writeFile(join(parent, 'secrets.json'), '{"token":"outside the UI folder"}');
  await writeFile(join(parent, 'ui-evil.txt'), 'a sibling whose name starts like the UI folder');
});

const text = async (res: Response | null) => (res ? await res.text() : null);

describe('serveUi', () => {
  it('serves a file with its type, hashed assets as immutable', async () => {
    const res = await serveUi(root, '/assets/app-1a2b.js');
    expect(res?.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res?.headers.get('cache-control')).toContain('immutable');
    expect(await text(res)).toBe('console.log(1)');
    expect((await serveUi(root, '/index.html'))?.headers.get('cache-control')).toBe('no-cache');
  });

  it('answers client-side routes and folders with the app shell', async () => {
    for (const p of ['/', '/mail/inbox', '/settings/labels', '/assets/']) expect(await text(await serveUi(root, p))).toContain('shell');
  });

  it('never reads outside the UI folder', async () => {
    for (const p of ['/../secrets.json', '/%2e%2e/secrets.json', '/..%2fsecrets.json', '/assets/..%2f..%2fsecrets.json', '/%2e%2e%5csecrets.json', '/../ui-evil.txt']) {
      const body = await text(await serveUi(root, p));
      expect(body ?? '').not.toContain('outside the UI folder');
      expect(body ?? '').not.toContain('sibling');
    }
    expect(await serveUi(root, '/../secrets.json')).toBeNull();
    expect(await serveUi(root, '/%2e%2e/secrets.json')).toBeNull();
  });

  it('refuses malformed escapes and NUL bytes instead of throwing', async () => {
    for (const p of ['/%E0%A4%A', '/%', '/%zz', '/index.html%00.js']) expect(await serveUi(root, p)).toBeNull();
  });

  it('is null when the UI is not built', async () => {
    expect(await serveUi(join(parent, 'missing'), '/')).toBeNull();
  });
});

describe('isHostPath', () => {
  it('sends /app-config, /api/* and /host/* to the host, everything else to the UI', () => {
    for (const p of ['/app-config', '/api/messages', '/host/setup/state']) expect(isHostPath(p)).toBe(true);
    for (const p of ['/', '/index.html', '/apix', '/app-config.js', '/hosts', '/settings/api']) expect(isHostPath(p)).toBe(false);
  });
});
