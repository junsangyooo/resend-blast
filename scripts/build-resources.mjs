// Builds the files the host ships next to the app (desktop: process.resourcesPath, server: RESOURCES_DIR):
//   build/resources/worker/{index.js,index.js.map,worker.json}  Worker bundle the host deploys at setup
//   build/resources/migrations/*.sql                             D1 migrations the host applies
//   build/resources/agent/{mcp.cjs,cli.cjs}                      agent MCP server and CLI the host installs
// Usage: node scripts/build-resources.mjs
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BuildError, main, pnpm, root, version } from './lib.mjs';

const out = path.join(root, 'build', 'resources');
const workerApp = path.join(root, 'apps', 'worker');
const agentPkg = path.join(root, 'packages', 'agent');

/** JSONC → JSON text: drops // and /* *\/ comments and trailing commas, leaving strings untouched. */
function stripJsonc(text) {
  const skip = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/; // whitespace and comments
  let s = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      s += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      s += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else if (!(c === ',' && /^[}\]]/.test(text.slice(i + 1).replace(skip, '')))) {
      s += c; // (a comma right before } or ] is a trailing comma: dropped)
    }
  }
  return s;
}

function buildWorker() {
  const dir = path.join(out, 'worker');
  pnpm(['exec', 'wrangler', 'deploy', '--dry-run', '--outdir', dir], {
    cwd: workerApp,
    env: { WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
  });
  rmSync(path.join(dir, 'README.md'), { force: true }); // wrangler's note about the folder, not part of the Worker
  for (const f of ['index.js', 'index.js.map']) {
    if (!existsSync(path.join(dir, f))) throw new BuildError(`wrangler did not write ${f}`);
  }

  const config = JSON.parse(stripJsonc(readFileSync(path.join(workerApp, 'wrangler.jsonc'), 'utf8')));
  if (!config.name || !config.compatibility_date) throw new BuildError('apps/worker/wrangler.jsonc needs name and compatibility_date');
  const meta = {
    name: config.name,
    main: 'index.js',
    compatibility_date: config.compatibility_date,
    compatibility_flags: config.compatibility_flags ?? [],
    version,
  };
  writeFileSync(path.join(dir, 'worker.json'), `${JSON.stringify(meta, null, 2)}\n`);
}

function copyMigrations() {
  const from = path.join(workerApp, 'migrations');
  const dir = path.join(out, 'migrations');
  const files = readdirSync(from).filter((f) => f.endsWith('.sql')).sort();
  if (files.length === 0) throw new BuildError('apps/worker/migrations has no .sql files');
  mkdirSync(dir, { recursive: true });
  for (const f of files) copyFileSync(path.join(from, f), path.join(dir, f));
}

function buildAgent() {
  const pkg = JSON.parse(readFileSync(path.join(agentPkg, 'package.json'), 'utf8'));
  if (!pkg.scripts?.build) {
    throw new BuildError(
      'packages/agent has no "build" script. It must build dist/mcp.cjs and dist/cli.cjs ' +
        '(worker and migrations were built; build/resources/agent was not).',
    );
  }
  pnpm(['--filter', '@email-blast/agent', 'build']);
  const dir = path.join(out, 'agent');
  mkdirSync(dir, { recursive: true });
  for (const f of ['mcp.cjs', 'cli.cjs']) {
    const from = path.join(agentPkg, 'dist', f);
    if (!existsSync(from)) throw new BuildError(`the @email-blast/agent build did not write dist/${f}`);
    copyFileSync(from, path.join(dir, f));
  }
}

function list(dir, prefix = '') {
  for (const name of readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) list(p, `${prefix}${name}/`);
    else console.log(`  ${(prefix + name).padEnd(28)} ${(statSync(p).size / 1024).toFixed(1).padStart(8)} KiB`);
  }
}

function buildResources() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  buildWorker();
  copyMigrations();
  buildAgent();
  console.log(`\nbuild/resources (version ${version}):`);
  list(out);
}

main(buildResources);
