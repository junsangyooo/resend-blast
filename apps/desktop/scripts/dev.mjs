// Development: build the main process, then open Electron on the running Vite dev server.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

execFileSync(process.execPath, ['scripts/build-main.mjs'], { stdio: 'inherit' });
const electron = createRequire(import.meta.url)('electron');
const child = spawn(electron, ['.'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    EMAIL_BLAST_UI_URL: process.env.EMAIL_BLAST_UI_URL ?? 'http://localhost:5173',
  },
});
child.on('exit', (code) => process.exit(code ?? 0));
