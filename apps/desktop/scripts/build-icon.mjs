// Renders build-assets/icon.svg to <repo>/build/icons/icon.png (1024×1024) with Electron.
// electron-builder makes the .icns (macOS) and .ico (Windows) from that PNG.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const svg = path.resolve(here, '../build-assets/icon.svg');
const out = path.resolve(here, '../../../build/icons/icon.png');

mkdirSync(path.dirname(out), { recursive: true });
rmSync(out, { force: true });
const electron = createRequire(import.meta.url)('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const r = spawnSync(electron, [path.join(here, 'render-icon.cjs'), svg, out], { stdio: 'inherit', env, timeout: 60_000 });
if (r.status !== 0 || !existsSync(out)) {
  console.error(`build-icon: rendering ${path.relative(process.cwd(), svg)} failed (exit ${r.status ?? r.signal})`);
  process.exit(1);
}
console.log(`build-icon: wrote ${out}`);
