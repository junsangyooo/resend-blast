// Production bundle for the Linux server: dist/server.mjs, one ESM file with the host and every dependency
// inside (the image ships no node_modules). The version comes from the root package.json.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(dir, '../../package.json'), 'utf8'));

await build({
  absWorkingDir: dir,
  entryPoints: ['src/index.ts'],
  outfile: 'dist/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  define: { 'process.env.APP_VERSION': JSON.stringify(version) },
});
