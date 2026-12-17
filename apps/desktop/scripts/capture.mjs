// Development check: open the built app, save a screenshot, quit (killed after 45 s if it hangs).
// Usage: node scripts/capture.mjs <out.png> [delayMs]
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const out = path.resolve(process.argv[2] ?? 'capture.png');
execFileSync(process.execPath, ['scripts/build-main.mjs'], { stdio: 'ignore' });
const electron = createRequire(import.meta.url)('electron');
const child = spawn(electron, ['.'], {
  stdio: 'inherit',
  env: { ...process.env, EMAIL_BLAST_CAPTURE: out, EMAIL_BLAST_CAPTURE_DELAY: process.argv[3] ?? '3000' },
});
const guard = setTimeout(() => child.kill('SIGKILL'), 45_000);
child.on('exit', (code) => {
  clearTimeout(guard);
  console.log(`saved ${out} (exit ${code})`);
});
