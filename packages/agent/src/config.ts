/**
 * Where the CLI and MCP server find the Worker and their token:
 *   1. EMAIL_BLAST_URL + EMAIL_BLAST_TOKEN
 *   2. EMAIL_BLAST_CONFIG = path of a JSON file { url, token } (the app writes one per installed client)
 *   3. ~/.config/email-blast/agent.json ($XDG_CONFIG_HOME respected)
 * Files must be readable only by their owner (0600), like ssh keys; we refuse wider ones.
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createClient, type ApiClient, type Scope } from '@email-blast/api';
/** The app's version (root package.json), set by scripts/build.mjs; 'dev' when run from source. */
declare const __APP_VERSION__: string | undefined;
export const AGENT_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

export interface AgentConfig {
  url: string;
  token: string;
}

/** What the app stores for a client it installed (token metadata lets it list and replace installs). */
export interface StoredAgentConfig extends AgentConfig {
  tokenId?: string;
  name?: string;
  scopes?: Scope[];
  createdAt?: string;
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

export function configDir(env: Env = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'email-blast');
}

export function defaultConfigPath(env: Env = process.env): string {
  return join(configDir(env), 'agent.json');
}

/** https, or http only for this machine (local `wrangler dev`). */
export function checkWorkerUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ConfigError(`Not a URL: ${url}`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new ConfigError('The Worker URL must start with https://');
  return u.origin;
}

export async function loadConfig(env: Env = process.env): Promise<AgentConfig & { source: string }> {
  if (env.EMAIL_BLAST_URL || env.EMAIL_BLAST_TOKEN) {
    if (!env.EMAIL_BLAST_URL || !env.EMAIL_BLAST_TOKEN) throw new ConfigError('Set both EMAIL_BLAST_URL and EMAIL_BLAST_TOKEN');
    return { url: checkWorkerUrl(env.EMAIL_BLAST_URL), token: env.EMAIL_BLAST_TOKEN, source: 'env' };
  }
  const path = env.EMAIL_BLAST_CONFIG || defaultConfigPath(env);
  let text: string;
  try {
    if (process.platform !== 'win32' && ((await stat(path)).mode & 0o077) !== 0) {
      throw new ConfigError(`${path} is readable by other users. Run: chmod 600 ${path}`);
    }
    text = await readFile(path, 'utf8');
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ConfigError(`No connection. Set EMAIL_BLAST_URL and EMAIL_BLAST_TOKEN, or run: email-blast setup --url <worker url> (token on stdin)`);
    }
    throw new ConfigError(`Cannot read ${path}: ${(e as Error).message}`);
  }
  let parsed: Partial<AgentConfig>;
  try {
    parsed = JSON.parse(text) as Partial<AgentConfig>;
  } catch {
    throw new ConfigError(`${path} is not valid JSON`);
  }
  if (typeof parsed.url !== 'string' || typeof parsed.token !== 'string' || !parsed.token) throw new ConfigError(`${path} needs "url" and "token"`);
  return { url: checkWorkerUrl(parsed.url), token: parsed.token, source: path };
}

/**
 * Write a file only its owner can read (0600; the folder is made 0700 when missing). The data goes to a temp
 * file in the same folder first, then a rename, so nobody reads half a file. The temp name carries the process
 * id and a random part: the app and the CLI writing the same file never share one.
 */
export async function writePrivateFile(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, data, { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Write a connection file readable only by its owner. */
export function saveConfig(path: string, config: StoredAgentConfig): Promise<void> {
  return writePrivateFile(path, `${JSON.stringify(config, null, 2)}\n`);
}

export function agentClient(config: AgentConfig, fetchImpl?: typeof fetch): ApiClient {
  // workers.dev refuses default library User-Agents.
  return createClient({ baseUrl: config.url, token: config.token, headers: { 'User-Agent': `email-blast-agent/${AGENT_VERSION}` }, fetch: fetchImpl });
}
