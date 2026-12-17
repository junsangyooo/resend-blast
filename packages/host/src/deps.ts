/** What the desktop app and the Linux server hand to the shared host. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface HostDeps {
  mode: 'desktop' | 'server';
  version: string;
  platform: 'darwin' | 'win32' | 'linux';
  /** Encrypted on desktop (safeStorage), a 0600 file on the server. Keys: see keys.ts SECRET. */
  secrets: KeyValueStore;
  /** Plain values (setup progress, Worker URL, account id). Keys: see keys.ts STATE. */
  state: KeyValueStore;
  /** Files shipped with the app: the built Worker bundle and the D1 migrations. */
  resources: { workerDir: string; migrationsDir: string; agentDir: string };
  /** Server only: password sign-in state for /app-config. */
  auth?: { kind: 'password' | 'unset'; signedIn: (req: Request) => Promise<boolean> };
  /** Fixed Worker connection (server env WORKER_URL/WORKER_TOKEN, local development). Overrides stored values. */
  worker?: { url: string; token: string };
  /**
   * Folders searched for the AI CLIs, best first, absolute only (cli-path.ts). The desktop app passes
   * `desktopCliDirs` (the login shell's PATH); absent = this process's PATH plus the CLI installers' folders.
   */
  cliDirs?: Promise<string[]>;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** Hono env of the host app and its routers (each handler reads `c.get('deps')`). */
export type HostEnv = { Variables: { deps: HostDeps } };
