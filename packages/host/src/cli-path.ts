/**
 * Where the person's AI CLIs are. An app opened from the Finder gets a bare PATH (/usr/bin:/bin:/usr/sbin:/sbin), not
 * the one their terminal has, so a CLI installed by its own installer (~/.local/bin), Homebrew or npm is not on it.
 * Desktop on macOS and Linux reads the login shell's PATH once; every host adds the places the supported CLIs'
 * installers put them. Only absolute directories are searched: an empty or relative PATH entry (the working folder)
 * never supplies a binary.
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { HostDeps } from './deps.ts';

type Platform = HostDeps['platform'];

/**
 * The supported CLIs' install places (checked 2026-12-18 against their installers): Claude Code's native installer
 * links ~/.local/bin/claude (Windows %USERPROFILE%\.local\bin\claude.exe); Codex's install.sh writes
 * ${CODEX_INSTALL_DIR:-$HOME/.local/bin}/codex and install.ps1 %LOCALAPPDATA%\Programs\OpenAI\Codex\bin; Homebrew
 * casks link into /opt/homebrew/bin (Apple silicon), /usr/local/bin (Intel) or Linuxbrew's bin; npm's global bin is
 * /usr/local/bin or Homebrew's for their Node, ~/.npm-global/bin with npm's own permission fix, %APPDATA%\npm on
 * Windows; Linux packages go to /usr/bin.
 */
export function knownCliDirs(platform: Platform, home: string, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local');
    const roaming = env.APPDATA ?? win32.join(home, 'AppData', 'Roaming');
    return [win32.join(home, '.local', 'bin'), win32.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'), win32.join(roaming, 'npm')];
  }
  return [
    ...(env.CODEX_INSTALL_DIR ? [env.CODEX_INSTALL_DIR] : []),
    posix.join(home, '.local', 'bin'),
    posix.join(home, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/home/linuxbrew/.linuxbrew/bin',
    '/usr/bin',
    '/bin',
  ];
}

/** PATH entries in order, without duplicates, keeping only absolute directories. */
export function absoluteDirs(platform: Platform, ...paths: (string | null | undefined)[]): string[] {
  const p = platform === 'win32' ? win32 : posix;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const path of paths) {
    for (const raw of (path ?? '').split(p.delimiter)) {
      const dir = raw.trim();
      if (!dir || !p.isAbsolute(dir)) continue;
      const key = platform === 'win32' ? dir.toLowerCase() : dir;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(dir);
    }
  }
  return out;
}

/** Runs the login shell and gives what it printed (fake in tests). */
export type ShellRun = (shell: string, args: string[], timeoutMs: number) => Promise<string>;

const MARK = '__EMAIL_BLAST_PATH__';

/**
 * The real runner. An interactive shell ignores SIGTERM, and an rc file may wait (`read`, `sleep`), so: stdin is
 * /dev/null (a `read` gets end of file at once), the shell leads its own process group, and on the time limit the
 * whole group gets SIGKILL. It answers as soon as the PATH between the markers has arrived.
 */
export function shellRunner(env: NodeJS.ProcessEnv = process.env): ShellRun {
  return (shell, args, timeoutMs) =>
    new Promise((resolve, reject) => {
      let out = '';
      let done = false;
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(shell, args, { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true, windowsHide: true });
      } catch (e) {
        return reject(e instanceof Error ? e : new Error(String(e)));
      }
      const killGroup = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      };
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        killGroup();
        if (err) reject(err);
        else resolve(out);
      };
      const timer = setTimeout(() => finish(new Error(`login shell gave no PATH in ${timeoutMs} ms`)), timeoutMs);
      child.stdout!.setEncoding('utf8').on('data', (d: string) => {
        if (out.length < 1 << 20) out += d;
        if (out.split(MARK).length > 2) finish();
      });
      child.on('error', (e) => finish(e));
      child.on('close', () => finish());
    });
}

/**
 * The PATH an interactive login shell sets (profile and rc files), or null when it cannot be read in time. Its
 * startup output (a banner, a message of the day) is skipped: only what sits between the markers counts. Always
 * settles within `timeoutMs`, whatever the runner does.
 */
export async function loginShellPath(shell: string | undefined, run: ShellRun = shellRunner(), timeoutMs = 3000): Promise<string | null> {
  if (!shell || !posix.isAbsolute(shell)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const read = (async () => {
    const out = await run(shell, ['-ilc', `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`], timeoutMs);
    return new RegExp(`${MARK}([^\n]*?)${MARK}`).exec(out)?.[1] || null;
  })().catch(() => null);
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Where to look, best first: the login shell's PATH, this process's PATH, then the known install places. */
export function cliSearchDirs(o: { platform: Platform; home: string; env: NodeJS.ProcessEnv; shellPath: string | null }): string[] {
  return absoluteDirs(o.platform, o.shellPath, o.env.PATH ?? o.env.Path, knownCliDirs(o.platform, o.home, o.env).join(o.platform === 'win32' ? win32.delimiter : posix.delimiter));
}

export type IsExecutable = (file: string) => boolean;

const isExecutableFile: IsExecutable = (file) => {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Where a CLI is. On Windows an npm install is a `.cmd` shim: Node cannot start one without a shell, and through
 * cmd.exe the system prompt (an argument) would meet cmd's quoting, so a shim is reported, never run.
 */
export type CliLocation = { kind: 'exe'; path: string } | { kind: 'shim'; path: string };

/** `command` in `dirs`: on Windows a real .exe in any folder before a .cmd/.bat shim in an earlier one. */
export function findCli(command: string, dirs: string[], platform: Platform, isExecutable: IsExecutable = isExecutableFile): CliLocation | null {
  const p = platform === 'win32' ? win32 : posix;
  const abs = dirs.filter((d) => p.isAbsolute(d));
  const look = (name: string) => {
    for (const dir of abs) {
      const file = p.join(dir, name);
      if (isExecutable(file)) return file;
    }
    return null;
  };
  if (platform !== 'win32') {
    const file = look(command);
    return file ? { kind: 'exe', path: file } : null;
  }
  const exe = look(`${command}.exe`);
  if (exe) return { kind: 'exe', path: exe };
  const shim = look(`${command}.cmd`) ?? look(`${command}.bat`);
  return shim ? { kind: 'shim', path: shim } : null;
}

const joinPath = (platform: Platform, dirs: string[]) => dirs.join(platform === 'win32' ? win32.delimiter : posix.delimiter);

/**
 * The desktop app's folders, worked out once at startup: on macOS and Linux it asks the login shell, since an app
 * opened from the Finder or a launcher does not inherit the terminal's PATH. Against the real environment the list
 * also becomes this process's PATH, the one the CLIs run with (a CLI installed by npm starts with
 * `#!/usr/bin/env node`); tests pass their own `env` and change nothing.
 */
export async function desktopCliDirs(platform: Platform, o: { run?: ShellRun; env?: NodeJS.ProcessEnv; home?: string; timeoutMs?: number } = {}): Promise<string[]> {
  const env = o.env ?? process.env;
  const shellPath = platform === 'win32' ? null : await loginShellPath(env.SHELL, o.run ?? shellRunner(env), o.timeoutMs);
  const dirs = cliSearchDirs({ platform, home: o.home ?? homedir(), env, shellPath });
  if (!o.env) process.env.PATH = joinPath(platform, dirs);
  return dirs;
}

/**
 * `deps.cliDirs`, or without it (the server) this process's PATH and the installers' folders, read on first use. A
 * list that fails falls back to the same.
 */
const defaults = new WeakMap<HostDeps, Promise<string[]>>();

function cliDirsOf(deps: HostDeps): Promise<string[]> {
  let p = defaults.get(deps);
  if (!p) {
    const fallback = () => cliSearchDirs({ platform: deps.platform, home: homedir(), env: process.env, shellPath: null });
    p = deps.cliDirs ? deps.cliDirs.catch(fallback) : Promise.resolve().then(fallback);
    defaults.set(deps, p);
  }
  return p;
}

/** Where the CLI is, or null when it is in none of the folders (it is then not run at all). */
export async function locateCli(deps: HostDeps, command: string, isExecutable?: IsExecutable): Promise<CliLocation | null> {
  return findCli(command, await cliDirsOf(deps), deps.platform, isExecutable);
}
