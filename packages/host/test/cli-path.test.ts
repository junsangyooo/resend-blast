import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliStatusView } from '@email-blast/api';
import { createHostApp, desktopCliDirs } from '../src/index.ts';
import { absoluteDirs, cliSearchDirs, findCli, loginShellPath, shellRunner, type ShellRun } from '../src/cli-path.ts';
import { cliStatusAt } from '../src/routes/ai.ts';
import { memoryStore } from './memory-store.ts';

/** What an app opened from the Finder gets, whatever the terminal has. */
const FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const MARK = '__EMAIL_BLAST_PATH__';

/** A login shell that does not answer in time. */
const deadShell: ShellRun = async () => {
  throw new Error('timed out');
};

/** A fake Claude Code: `--version` and `auth status` only, the two commands the status check runs. */
const FAKE_CLAUDE = `#!/bin/sh
case "$1" in
  --version) echo "9.9.9 (Claude Code)" ;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}' ;;
  *) exit 1 ;;
esac
`;

async function executable(dir: string, name: string, body: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, name);
  await writeFile(file, body);
  await chmod(file, 0o755);
  return file;
}

let home: string;
const savedPath = process.env.PATH;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'eb-home-'));
});
afterEach(() => {
  process.env.PATH = savedPath;
});

describe('CLI discovery on the desktop app', () => {
  it('finds a CLI installed only in ~/.local/bin while the app has a bare Finder PATH', async () => {
    const claude = await executable(join(home, '.local', 'bin'), 'claude', FAKE_CLAUDE);
    process.env.PATH = FINDER_PATH;
    const dirs = await desktopCliDirs('darwin', { run: deadShell, env: { PATH: FINDER_PATH, SHELL: '/bin/zsh' }, home });
    expect(findCli('claude', dirs, 'darwin')).toEqual({ kind: 'exe', path: claude });

    // Through the host: the status check runs that file (this machine's own CLIs stay out of the folders).
    const app = createHostApp({
      mode: 'desktop',
      version: '0.0.0-test',
      platform: 'darwin',
      secrets: memoryStore(),
      state: memoryStore(),
      resources: { workerDir: '/nonexistent', migrationsDir: '/nonexistent', agentDir: '/nonexistent' },
      cliDirs: Promise.resolve(dirs.filter((d) => d.startsWith(home))),
    });
    const views = (await (await app.request('/host/ai/cli')).json()) as CliStatusView[];
    expect(views).toEqual([
      { id: 'claude-code', installed: true, signedIn: true, version: '9.9.9', problem: null },
      { id: 'codex', installed: false, signedIn: null, version: null, problem: 'cli_missing' },
    ]);
  });

  it("uses the login shell's PATH first, read between markers past any startup output", async () => {
    const custom = join(home, '.volta', 'bin');
    const claude = await executable(custom, 'claude', FAKE_CLAUDE);
    const run = vi.fn<ShellRun>(async () => `Last login: Fri Dec 18\n${MARK}${custom}:/usr/bin${MARK}`);
    const dirs = await desktopCliDirs('darwin', { run, env: { PATH: FINDER_PATH, SHELL: '/bin/zsh' }, home });
    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith('/bin/zsh', ['-ilc', expect.stringContaining('"$PATH"')], 3000);
    expect(dirs[0]).toBe(custom);
    expect(findCli('claude', dirs, 'darwin')).toEqual({ kind: 'exe', path: claude });
  });

  it('covers where each supported installer puts its CLI', async () => {
    const dirs = await desktopCliDirs('darwin', { run: deadShell, env: { PATH: FINDER_PATH, SHELL: '/bin/zsh', CODEX_INSTALL_DIR: '/opt/codex/bin' }, home });
    expect(dirs).toEqual(
      expect.arrayContaining([join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/opt/codex/bin', ...FINDER_PATH.split(':')]),
    );
    const win = vi.fn<ShellRun>();
    const winDirs = await desktopCliDirs('win32', { run: win, env: { Path: 'C:\\Windows\\system32', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, home: 'C:\\Users\\a' });
    expect(win).not.toHaveBeenCalled();
    expect(winDirs).toEqual(['C:\\Windows\\system32', 'C:\\Users\\a\\.local\\bin', 'C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin', 'C:\\Users\\a\\AppData\\Roaming\\npm']);
    const exe = (f: string) => f === 'C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe';
    expect(findCli('codex', winDirs, 'win32', exe)).toEqual({ kind: 'exe', path: 'C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe' });
  });

  it('never lets an empty or relative PATH entry supply a binary', async () => {
    const run: ShellRun = async () => `${MARK}.::bin:./node_modules/.bin:/usr/bin${MARK}`;
    const dirs = await desktopCliDirs('darwin', { run, env: { PATH: `.:${FINDER_PATH}::tools`, SHELL: '/bin/zsh' }, home });
    expect(dirs.every((d) => d.startsWith('/'))).toBe(true);
    expect(cliSearchDirs({ platform: 'linux', home, env: { PATH: '.:bin:' }, shellPath: '' }).every((d) => d.startsWith('/'))).toBe(true);
    expect(absoluteDirs('win32', '.;bin;C:\\Tools;\\\\server\\share')).toEqual(['C:\\Tools', '\\\\server\\share']);

    const looked: string[] = [];
    const any = (f: string) => (looked.push(f), true);
    expect(findCli('claude', ['.', '', 'bin', './x'], 'darwin', any)).toBeNull();
    expect(looked).toEqual([]);
  });

  it('falls back quietly when the login shell cannot be read', async () => {
    const run = vi.fn<ShellRun>();
    expect(await loginShellPath(undefined, run)).toBeNull();
    expect(await loginShellPath('zsh', run)).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(await loginShellPath('/bin/zsh', deadShell)).toBeNull();
    expect(await loginShellPath('/bin/zsh', async () => 'no markers here')).toBeNull();

    // The real runner against stand-in shells: one prints a banner then runs the command, one never answers.
    const shells = join(home, 'shells');
    const sh = await executable(shells, 'login-sh', '#!/bin/sh\necho "Welcome"\nshift\nPATH=/from/login/shell:/usr/bin\nexport PATH\neval "$1"\n');
    expect(await loginShellPath(sh)).toBe('/from/login/shell:/usr/bin');
    const stuck = await executable(shells, 'stuck-sh', '#!/bin/sh\nsleep 5\n');
    const t0 = Date.now();
    expect(await loginShellPath(stuck, undefined, 200)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('the login shell never holds up the CLI list', () => {
  it('a runner that never answers still gives up at the limit, and the folders come without it', async () => {
    const never: ShellRun = () => new Promise(() => {});
    const t0 = Date.now();
    expect(await loginShellPath('/bin/zsh', never, 300)).toBeNull();
    const dirs = await desktopCliDirs('darwin', { run: never, env: { PATH: FINDER_PATH, SHELL: '/bin/zsh' }, home, timeoutMs: 300 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(dirs).toContain(join(home, '.local', 'bin'));
  });

  // A real interactive login shell (it ignores SIGTERM), with a temporary HOME and rc file.
  const LIMIT = 1000;
  const MARGIN = 700;
  describe.each([
    ['/bin/bash', '.bash_profile'],
    ['/bin/zsh', '.zshrc'],
  ])('%s', (shell, rcFile) => {
    const skip = process.platform === 'win32' || !existsSync(shell);
    const runIn = (rc: string) => {
      const env = { PATH: FINDER_PATH, HOME: home, ZDOTDIR: home, TERM: 'dumb' };
      return writeFile(join(home, rcFile), rc).then(() => shellRunner(env));
    };

    it.skipIf(skip)('an rc file that reads input gets end of file at once, and its PATH comes back', async () => {
      const run = await runIn('read answer\nexport PATH="/from/rc/bin:$PATH"\n');
      const t0 = Date.now();
      const path = await loginShellPath(shell, run, LIMIT);
      expect(Date.now() - t0).toBeLessThan(LIMIT + MARGIN);
      expect(path?.split(':')[0]).toBe('/from/rc/bin');
    });

    it.skipIf(skip)('an rc file that sleeps is stopped at the limit, with what it started', async () => {
      const pidFile = join(home, 'sleep.pid');
      const run = await runIn(`/bin/sh -c 'echo $$ > "${pidFile}"; exec sleep 30'\n`);
      const t0 = Date.now();
      expect(await loginShellPath(shell, run, LIMIT)).toBeNull();
      expect(Date.now() - t0).toBeLessThan(LIMIT + MARGIN);
      // The whole process group got SIGKILL: the sleep the rc file started is gone too.
      const pid = Number(readFileSync(pidFile, 'utf8'));
      await new Promise((r) => setTimeout(r, 100));
      expect(() => process.kill(pid, 0)).toThrow();
    });
  });
});

describe('Windows: npm .cmd shims', () => {
  const NPM = 'C:\\Users\\a\\AppData\\Roaming\\npm';
  const LOCAL_BIN = 'C:\\Users\\a\\.local\\bin';
  const layout = (files: string[]) => (f: string) => files.includes(f);

  it('only a .cmd: reported as an npm install, never run', async () => {
    const at = findCli('codex', [NPM, LOCAL_BIN], 'win32', layout([`${NPM}\\codex.cmd`]));
    expect(at).toEqual({ kind: 'shim', path: `${NPM}\\codex.cmd` });
    expect(await cliStatusAt('codex', at)).toEqual({ id: 'codex', installed: true, signedIn: null, version: null, problem: 'cli_npm_shim' });
  });

  it('a .exe and a .cmd: the .exe wins, even in a later folder', () => {
    const files = [`${NPM}\\claude.cmd`, `${LOCAL_BIN}\\claude.exe`];
    expect(findCli('claude', [NPM, LOCAL_BIN], 'win32', layout(files))).toEqual({ kind: 'exe', path: `${LOCAL_BIN}\\claude.exe` });
  });

  it('a start that fails before the process exists is a status, not a failed list', async () => {
    // Node throws at once for a .cmd on Windows (EINVAL); a NUL in the path throws the same way everywhere.
    expect(await cliStatusAt('codex', { kind: 'exe', path: '/usr/bin/codex\0' })).toEqual({ id: 'codex', installed: true, signedIn: null, version: null, problem: 'cli_check_failed' });
  });
});
