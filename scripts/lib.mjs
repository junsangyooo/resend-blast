// Helpers shared by build-resources.mjs and release.mjs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The release version: root package.json "version" (desktop apps, Worker bundle, server image). */
export const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;

export class BuildError extends Error {}

/** Runs a command with inherited output; throws BuildError when it fails. */
export function run(cmd, args, { cwd = root, env } = {}) {
  console.log(`\n> ${path.relative(root, cwd) || '.'}$ ${[cmd, ...args].join(' ')}`);
  const r = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...env },
    shell: process.platform === 'win32' && !path.isAbsolute(cmd),
  });
  if (r.error) throw new BuildError(`${cmd} could not start: ${r.error.message}`);
  if (r.status !== 0) throw new BuildError(`${cmd} ${args.join(' ')} failed (exit ${r.status ?? r.signal})`);
}

/** The pnpm that started this script (npm_execpath), else corepack's (reads "packageManager"). */
function pnpmCommand() {
  const execPath = process.env.npm_execpath;
  return execPath && /pnpm/i.test(execPath) ? [process.execPath, execPath] : ['corepack', 'pnpm'];
}

export function pnpm(args, opts) {
  const [cmd, ...pre] = pnpmCommand();
  run(cmd, [...pre, ...args], opts);
}

/** Puts that pnpm on PATH (build/bin) for tools that spawn `pnpm` by name, such as electron-builder. */
export function exposePnpm() {
  const bin = path.join(root, 'build', 'bin');
  const [cmd, ...pre] = pnpmCommand();
  const quoted = [cmd, ...pre].map((a) => `"${a}"`).join(' ');
  mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') writeFileSync(path.join(bin, 'pnpm.cmd'), `@${quoted} %*\r\n`);
  else writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\nexec ${quoted} "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
}

/** Runs main() and turns a BuildError into one clear line and exit code 1. */
export function main(fn) {
  Promise.resolve()
    .then(fn)
    .catch((e) => {
      console.error(`\n${e instanceof BuildError ? 'Build failed' : 'Unexpected error'}: ${e instanceof BuildError ? e.message : e.stack}`);
      process.exit(1);
    });
}
