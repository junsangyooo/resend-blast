// Bundle the MCP server and the CLI into self-contained CommonJS files for plain Node 22
// (the desktop runs them with its own binary and ELECTRON_RUN_AS_NODE=1; the server with its node).
//   node scripts/build.mjs            → dist/mcp.cjs, dist/cli.cjs
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, '../../package.json'), 'utf8'));

await build({
  absWorkingDir: root,
  entryPoints: { mcp: 'src/mcp.ts', cli: 'src/cli.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  banner: { js: '#!/usr/bin/env node' },
  legalComments: 'eof',
  define: { __APP_VERSION__: JSON.stringify(version) },
  logLevel: 'info',
});
