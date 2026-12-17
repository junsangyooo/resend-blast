/**
 * Desktop app (macOS, Windows). The screen is served from app://ui/ and talks to the shared host in this
 * process: app://ui/api/* (Worker proxy), app://ui/host/* (setup, keys, AI), app://ui/app-config.
 * There is no preload and no IPC: the renderer only ever sees relative URLs, never a token.
 */
import { app, BrowserWindow, protocol, safeStorage, session, shell } from 'electron';
import path from 'node:path';
import { createHostApp, desktopCliDirs, fileStore, isHostPath, revokeLeftoverChatTokens, serveUi, type FileCodec, type HostDeps } from '@email-blast/host';
import { attachCapture } from './capture';

/**
 * Development and screen checks only: the packaged app ignores every EMAIL_BLAST_* variable, so nothing in the
 * environment can point an installed app at another Worker, another UI or a capture script.
 */
const devEnv = (name: string): string | undefined => (app.isPackaged ? undefined : process.env[name]);

// Force the UI language (Chromium reads it at startup).
const devLang = devEnv('EMAIL_BLAST_LANG');
if (devLang) app.commandLine.appendSwitch('lang', devLang);

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, stream: true } },
]);

/** Packaged: next to the app (Contents/Resources on macOS). Development: the workspace build outputs. */
function resourcePath(...parts: string[]): string {
  return app.isPackaged ? path.join(process.resourcesPath, ...parts) : path.resolve(__dirname, '../../..', ...parts);
}

function isExternalAllowed(url: string): boolean {
  return /^(https?:|mailto:)/i.test(url);
}

/** Secrets file encrypted with the OS keychain (macOS Keychain, Windows DPAPI) through safeStorage. */
const keychain: FileCodec = {
  async encode(s) {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('OS keychain unavailable');
    return safeStorage.encryptStringAsync(s);
  },
  async decode(b) {
    return (await safeStorage.decryptStringAsync(b)).result;
  },
};

function createHost() {
  const data = app.getPath('userData');
  const resources = app.isPackaged ? process.resourcesPath : resourcePath('build', 'resources');
  const devBase = devEnv('EMAIL_BLAST_API_BASE');
  const devWorker = devBase ? { url: devBase, token: devEnv('EMAIL_BLAST_API_TOKEN') ?? '' } : undefined;
  const platform = process.platform === 'win32' ? 'win32' : process.platform === 'linux' ? 'linux' : 'darwin';
  const deps: HostDeps = {
    mode: 'desktop',
    version: app.getVersion(),
    platform,
    secrets: fileStore(path.join(data, 'secrets.bin'), keychain),
    state: fileStore(path.join(data, 'state.json')),
    resources: {
      workerDir: path.join(resources, 'worker'),
      migrationsDir: path.join(resources, 'migrations'),
      agentDir: path.join(resources, 'agent'),
    },
    worker: devWorker,
    // A Finder-launched app lacks the terminal's PATH: ask the login shell once, while the app starts.
    cliDirs: desktopCliDirs(platform),
  };
  // Chat tokens a run left behind when the app quit mid-run.
  revokeLeftoverChatTokens(deps).catch((e: unknown) => console.error(`chat token sweep failed: ${e instanceof Error ? e.message : String(e)}`));
  return createHostApp(deps);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'Email Blast',
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });

  // window.open / target=_blank → default browser (http, https, mailto only).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalAllowed(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const devUrl = devEnv('EMAIL_BLAST_UI_URL');
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('app://ui/') || (devUrl && url.startsWith(devUrl))) return;
    e.preventDefault();
    if (isExternalAllowed(url)) void shell.openExternal(url);
  });

  void win.loadURL(devUrl ?? 'app://ui/index.html');
  if (!attachCapture(win, devEnv)) win.once('ready-to-show', () => win.show());
  return win;
}

/** The screen asks for nothing but clipboard writes (copy buttons); every other permission is refused. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['clipboard-sanitized-write']);

app.whenReady().then(() => {
  const host = createHost();
  const root = app.isPackaged ? path.join(process.resourcesPath, 'ui') : resourcePath('packages', 'ui', 'dist');
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  protocol.handle('app', async (req) => {
    const { host: name, pathname } = new URL(req.url);
    if (name !== 'ui') return new Response('Not found', { status: 404 });
    if (isHostPath(pathname)) return host.fetch(req);
    // A UI file, or the app shell for client-side routes.
    return (await serveUi(root, pathname)) ?? new Response('Not found', { status: 404 });
  });

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
