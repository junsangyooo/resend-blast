import { build } from 'esbuild';

await build({
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
  entryPoints: ['src/main.ts'],
  outfile: 'dist-electron/main.cjs',
});
