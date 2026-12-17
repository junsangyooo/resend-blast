/**
 * Agent connection (F60–F62): give Claude Code, Codex, Claude Desktop or Cursor our MCP server.
 *
 * POST /host/agents/install makes a scoped token (Worker POST /api/tokens), keeps it in our own 0600 file
 * (~/.config/email-blast/<client>.json), and adds an `email-blast` MCP entry to the client's config that
 * points there with EMAIL_BLAST_CONFIG, so the token never sits in the client's config. Other entries are
 * kept; the config is backed up first in the same folder. Reinstalling replaces (and revokes) the old token.
 * GET /host/agents lists the clients we installed for.
 */
import { readFile, readlink, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Hono } from 'hono';
import { AGENT_CLIENT_NAME, AGENT_CLIENTS, type AgentClient, type AgentInstallInput, type AgentInstallResult, type InstalledAgent, type Scope } from '@email-blast/api';
import { configDir, saveConfig, SERVER_NAME, writePrivateFile, type StoredAgentConfig } from '@email-blast/agent';
import type { HostDeps, HostEnv } from '../deps.ts';
import { HostError, invalid, notConfigured, readBody } from '../http.ts';
import { workerClient, workerConnection } from '../worker.ts';
import { mcpLaunch, type McpLaunch } from '../agent-mcp.ts';

export const agentRoutes = new Hono<HostEnv>();

/** Scopes an installed agent may get. 'admin' (tokens, audit, settings) stays with the app. */
const AGENT_SCOPES: readonly Scope[] = ['read', 'draft', 'send', 'lists'];

const LABEL: Record<AgentClient, string> = AGENT_CLIENT_NAME;

type Env = Record<string, string | undefined>;

/** The client's MCP config file on this OS. */
export function clientConfigPath(client: AgentClient, platform: HostDeps['platform'], env: Env = process.env, home = homedir()): string {
  switch (client) {
    case 'claude-code':
      return join(home, '.claude.json');
    case 'codex':
      return join(env.CODEX_HOME || join(home, '.codex'), 'config.toml');
    case 'cursor':
      return join(home, '.cursor', 'mcp.json');
    case 'claude-desktop':
      if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
      if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
      return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude', 'claude_desktop_config.json');
  }
}

const credentialsPath = (client: AgentClient) => join(configDir(), `${client}.json`);

interface Entry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

function entryFor(launch: McpLaunch, credPath: string): Entry {
  return { command: launch.command, args: launch.args, env: { ...launch.env, EMAIL_BLAST_CONFIG: credPath } };
}

// ── Reading and writing client configs ───────────────────────────────────

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new HostError('internal', `Cannot read ${path}: ${(e as Error).message}`, 500);
  }
}

function parseJsonConfig(path: string, text: string | null): Record<string, unknown> {
  if (text === null || !text.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new HostError('invalid', `${path} is not a JSON object; fix or move it, then try again`, 422);
}

/** TOML header of our table or one of its subtables: [mcp_servers.email-blast] / [mcp_servers."email-blast".env] */
const OUR_TOML_TABLE = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${SERVER_NAME}|"${SERVER_NAME}"|'${SERVER_NAME}')\\s*(?:\\.[^\\]]*)?\\]\\s*(?:#.*)?$`);
const TOML_TABLE = /^\s*\[/;

/** The TOML text without our table (and its subtables); other tables and comments untouched. */
function withoutOurToml(text: string): { rest: string; found: boolean } {
  const out: string[] = [];
  let skipping = false;
  let found = false;
  for (const line of text.split(/\r?\n/)) {
    if (TOML_TABLE.test(line)) {
      skipping = OUR_TOML_TABLE.test(line);
      found ||= skipping;
    }
    if (!skipping) out.push(line);
  }
  return { rest: out.join('\n').replace(/\n+$/, ''), found };
}

const tomlString = (s: string) => JSON.stringify(s);

function tomlEntry(e: Entry): string {
  const env = Object.entries(e.env).map(([k, v]) => `${k} = ${tomlString(v)}`).join(', ');
  return [`[mcp_servers.${SERVER_NAME}]`, `command = ${tomlString(e.command)}`, `args = [${e.args.map(tomlString).join(', ')}]`, `env = { ${env} }`].join('\n');
}

function jsonEntry(client: AgentClient, e: Entry): Record<string, unknown> {
  return client === 'claude-code' ? { type: 'stdio', ...e } : { ...e };
}

/** The client's config with our entry put in (replacing an older one of ours; other entries kept). */
function withOurEntry(client: AgentClient, path: string, text: string | null, e: Entry): string {
  if (client === 'codex') {
    const { rest } = withoutOurToml(text ?? '');
    return `${rest ? `${rest}\n\n` : ''}${tomlEntry(e)}\n`;
  }
  const config = parseJsonConfig(path, text);
  const servers = config.mcpServers;
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers))) {
    throw new HostError('invalid', `${path}: "mcpServers" is not an object`, 422);
  }
  config.mcpServers = { ...(servers as Record<string, unknown> | undefined), [SERVER_NAME]: jsonEntry(client, e) };
  return `${JSON.stringify(config, null, 2)}\n`;
}

function hasOurEntry(client: AgentClient, path: string, text: string | null): boolean {
  if (text === null) return false;
  if (client === 'codex') return withoutOurToml(text).found;
  const servers = parseJsonConfig(path, text).mcpServers as Record<string, unknown> | undefined;
  return typeof servers === 'object' && servers !== null && SERVER_NAME in servers;
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

/** Where a write to `path` lands: the file a symlink points at (the link stays a link), else `path` itself. */
async function writeTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  try {
    return resolve(dirname(path), await readlink(path)); // a link to a file that does not exist yet
  } catch {
    return path;
  }
}

/**
 * Put our entry into the client's config. The file is read again right before writing, since the client may
 * have changed it while the token was made, and `build` merges into that copy. The copy is backed up first
 * (same folder as `path`, timestamp suffix), then the new text is written 0600 through a temp file + rename.
 */
async function writeConfig(path: string, build: (current: string | null) => string, now: Date): Promise<string | null> {
  const target = await writeTarget(path);
  const current = await readText(target);
  const next = build(current);
  let backup: string | null = null;
  if (current !== null) {
    // Never overwrite an earlier backup (two installs in the same second get -1, -2…).
    for (let n = 0; backup === null; n++) {
      const name = `${path}.bak-${stamp(now)}${n ? `-${n}` : ''}`;
      try {
        await writeFile(name, current, { flag: 'wx', mode: 0o600 });
        backup = name;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 99) throw e;
      }
    }
  }
  await writePrivateFile(target, next);
  return backup;
}

// ── Paste-able equivalents (no token in either) ───────────────────────────

function shellQuote(s: string, platform: HostDeps['platform']): string {
  if (/^[\w@%+=:,./-]+$/.test(s)) return s;
  return platform === 'win32' ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, `'\\''`)}'`;
}

function commandFor(client: AgentClient, e: Entry, platform: HostDeps['platform']): string | null {
  const q = (s: string) => shellQuote(s, platform);
  const envFlags = (flag: string) => Object.entries(e.env).flatMap(([k, v]) => [flag, q(`${k}=${v}`)]);
  const run = [e.command, ...e.args].map(q);
  if (client === 'claude-code') return ['claude', 'mcp', 'add', '--scope', 'user', ...envFlags('-e'), SERVER_NAME, '--', ...run].join(' ');
  if (client === 'codex') return ['codex', 'mcp', 'add', SERVER_NAME, ...envFlags('--env'), '--', ...run].join(' ');
  return null;
}

function snippetFor(client: AgentClient, e: Entry): string {
  return client === 'codex' ? `${tomlEntry(e)}\n` : `${JSON.stringify({ mcpServers: { [SERVER_NAME]: jsonEntry(client, e) } }, null, 2)}\n`;
}

// ── Input ─────────────────────────────────────────────────────────────────

function checkInput(body: Partial<AgentInstallInput>): { client: AgentClient; name: string; scopes: Scope[]; write: boolean } {
  if (!AGENT_CLIENTS.includes(body.client as AgentClient)) throw invalid(`client: one of ${AGENT_CLIENTS.join(', ')}`);
  const client = body.client as AgentClient;
  const name = body.name === undefined ? LABEL[client] : typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name)) throw invalid('name: 1-64 characters');
  const asked = body.scopes;
  if (!Array.isArray(asked) || !asked.length || !asked.every((s) => AGENT_SCOPES.includes(s))) {
    throw invalid(`scopes: one or more of ${AGENT_SCOPES.join(', ')}`);
  }
  if (typeof body.write !== 'boolean') throw invalid('write: true or false');
  return { client, name, scopes: AGENT_SCOPES.filter((s) => asked.includes(s)), write: body.write };
}

async function readStored(path: string): Promise<StoredAgentConfig | null> {
  const text = await readText(path);
  if (text === null) return null;
  try {
    return JSON.parse(text) as StoredAgentConfig;
  } catch {
    return null; // unreadable: it is replaced on the next install
  }
}

// ── Routes ────────────────────────────────────────────────────────────────

agentRoutes.post('/install', async (c) => {
  const deps = c.get('deps');
  const input = checkInput(await readBody<Partial<AgentInstallInput>>(c.req));
  const [conn, worker] = await Promise.all([workerConnection(deps), workerClient(deps)]);
  if (!conn || !worker) throw notConfigured('No Worker connected yet');
  const launch = await mcpLaunch(deps);

  const configPath = clientConfigPath(input.client, deps.platform);
  const credPath = credentialsPath(input.client);
  const entry = entryFor(launch, credPath);
  // Check the config can take our entry before making a token, so a broken config file costs nothing.
  if (input.write) withOurEntry(input.client, configPath, await readText(configPath), entry);
  const previous = await readStored(credPath);

  const token = await worker.createToken(input.name, input.scopes);
  let backupPath: string | null = null;
  try {
    if (input.write) backupPath = await writeConfig(configPath, (current) => withOurEntry(input.client, configPath, current, entry), deps.now?.() ?? new Date());
    await saveConfig(credPath, { url: conn.url, token: token.token, tokenId: token.id, name: token.name, scopes: token.scopes, createdAt: token.createdAt });
  } catch (e) {
    await worker.revokeToken(token.id).catch(() => undefined);
    throw e instanceof HostError ? e : new HostError('internal', `Could not write the agent config: ${(e as Error).message}`, 500);
  }

  let replacedTokenId: string | null = null;
  if (previous?.tokenId && previous.tokenId !== token.id) {
    await worker.revokeToken(previous.tokenId).catch((e: { code?: string }) => {
      if (e.code !== 'not_found') throw new HostError('upstream', `Installed, but the previous token ${previous.tokenId} could not be revoked: revoke it in Settings`, 502);
    });
    replacedTokenId = previous.tokenId;
  }

  const result: AgentInstallResult = {
    client: input.client,
    tokenId: token.id,
    configPath,
    written: input.write,
    backupPath,
    credentialsPath: credPath,
    command: commandFor(input.client, entry, deps.platform),
    snippet: snippetFor(input.client, entry),
    replacedTokenId,
  };
  return c.json(result);
});

agentRoutes.get('/', async (c) => {
  const deps = c.get('deps');
  const worker = await workerClient(deps);
  const tokens = worker ? await worker.tokens().catch(() => null) : null;
  const out: InstalledAgent[] = [];
  for (const client of AGENT_CLIENTS) {
    const configPath = clientConfigPath(client, deps.platform);
    const credPath = credentialsPath(client);
    const stored = await readStored(credPath);
    let configured: boolean;
    let configError: string | null = null;
    try {
      configured = hasOurEntry(client, configPath, await readText(configPath));
    } catch (e) {
      configured = false;
      configError = (e as Error).message;
    }
    if (!stored && !configured) continue;
    const t = stored?.tokenId && tokens ? tokens.find((x) => x.id === stored.tokenId) : undefined;
    out.push({
      client,
      configPath,
      configured,
      configError,
      credentialsPath: credPath,
      tokenId: stored?.tokenId ?? null,
      name: stored?.name ?? null,
      scopes: stored?.scopes ?? [],
      createdAt: stored?.createdAt ?? null,
      token: !stored?.tokenId ? 'missing' : !tokens ? 'unknown' : !t ? 'missing' : t.revokedAt ? 'revoked' : 'active',
    });
  }
  return c.json(out);
});
