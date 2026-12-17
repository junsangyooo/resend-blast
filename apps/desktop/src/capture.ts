import { app, type BrowserWindow } from 'electron';
import { writeFileSync } from 'node:fs';

/**
 * Development check used by scripts/capture.mjs: render the window, optionally run a script, save a PNG, quit.
 * EMAIL_BLAST_CAPTURE=<png path>, _DELAY (ms before), _JS (script), _AFTER (ms after the script); EMAIL_BLAST_LANG.
 * Returns false (does nothing) when EMAIL_BLAST_CAPTURE is not set. `env` reads development variables only.
 */
export function attachCapture(win: BrowserWindow, env: (name: string) => string | undefined): boolean {
  const out = env('EMAIL_BLAST_CAPTURE');
  if (!out) return false;
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.log(`[page ${e.level}] ${e.message}`);
  });
  // A language chosen earlier in the app (localStorage 'eb.lang') wins over Chromium's --lang, so a capture
  // asked for in EMAIL_BLAST_LANG sets it first and loads the page once more.
  const lang = env('EMAIL_BLAST_LANG');
  const settleLang = async (): Promise<boolean> => {
    if (!lang) return false;
    const changed = await win.webContents.executeJavaScript(
      `(() => { const l = ${JSON.stringify(lang)}; if (localStorage.getItem('eb.lang') === l) return false; localStorage.setItem('eb.lang', l); return true; })()`,
    );
    if (changed) win.webContents.reload();
    return changed as boolean;
  };
  win.webContents.on('did-finish-load', async () => {
    if (await settleLang()) return;
    setTimeout(async () => {
      const script = env('EMAIL_BLAST_CAPTURE_JS');
      if (script) {
        await win.webContents.executeJavaScript(script);
        await new Promise((r) => setTimeout(r, Number(env('EMAIL_BLAST_CAPTURE_AFTER') ?? 2000)));
      }
      writeFileSync(out, (await win.webContents.capturePage()).toPNG());
      app.quit();
    }, Number(env('EMAIL_BLAST_CAPTURE_DELAY') ?? 2500));
  });
  return true;
}
