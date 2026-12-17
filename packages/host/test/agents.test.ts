import { lstat, mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentInstallResult, InstalledAgent } from '@email-blast/api';
import { createHostApp } from '../src/index.ts';
import { clientConfigPath } from '../src/routes/agents.ts';
import { hostDeps, startFakeWorker, type FakeWorker } from './agent-fakes.ts';

let worker: FakeWorker;
let home: string;
let agentDir: string;
const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, CODEX_HOME: process.env.CODEX_HOME };

beforeAll(async () => {
  worker = await startFakeWorker();
});
afterAll(() => worker.close());

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'eb-home-'));
  agentDir = join(home, 'resources', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, 'mcp.cjs'), '// bundled MCP server\n');
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
  delete process.env.CODEX_HOME;
  worker.calls.length = 0;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const app = () => createHostApp(hostDeps(worker, { agentDir }));
const install = (body: unknown) => app().request('/host/agents/install', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const mode = async (p: string) => (await stat(p)).mode & 0o777;

describe('POST /host/agents/install', () => {
  it('adds our entry to Claude Code next to the others, backs up first, keeps the token out of the config', async () => {
    const configPath = join(home, '.claude.json');
    const before = { numStartups: 4, mcpServers: { other: { type: 'stdio', command: 'other-server', args: [] } } };
    await writeFile(configPath, JSON.stringify(before), { mode: 0o644 });

    const res = await install({ client: 'claude-code', scopes: ['draft', 'read'], write: true });
    expect(res.status).toBe(200);
    const r = (await res.json()) as AgentInstallResult;
    const credPath = join(home, '.config', 'email-blast', 'claude-code.json');
    expect(r).toMatchObject({ client: 'claude-code', configPath, written: true, credentialsPath: credPath, replacedTokenId: null });
    expect(r.backupPath).toBe(`${configPath}.bak-20261217T043000Z`);
    expect(JSON.parse(await readFile(r.backupPath!, 'utf8'))).toEqual(before);

    const text = await readFile(configPath, 'utf8');
    const config = JSON.parse(text);
    expect(config.numStartups).toBe(4);
    expect(config.mcpServers.other).toEqual(before.mcpServers.other);
    expect(config.mcpServers['email-blast']).toEqual({
      type: 'stdio',
      command: process.execPath,
      args: [join(agentDir, 'mcp.cjs')],
      env: { ELECTRON_RUN_AS_NODE: '1', EMAIL_BLAST_CONFIG: credPath },
    });
    expect(await mode(configPath)).toBe(0o600);

    const token = worker.tokens.find((t) => t.id === r.tokenId)!;
    expect(token).toMatchObject({ name: 'Claude Code', scopes: ['read', 'draft'] });
    for (const shown of [text, r.command ?? '', r.snippet]) expect(shown).not.toContain(token.token);
    expect(JSON.parse(await readFile(credPath, 'utf8'))).toMatchObject({ url: worker.url, token: token.token, tokenId: token.id, scopes: ['read', 'draft'] });
    expect(await mode(credPath)).toBe(0o600);
    expect(r.command).toBe(`claude mcp add --scope user -e ELECTRON_RUN_AS_NODE=1 -e EMAIL_BLAST_CONFIG=${credPath} email-blast -- ${process.execPath} ${join(agentDir, 'mcp.cjs')}`);
  });

  it('merges into the config as it is at write time and keeps a symlinked config a link', async () => {
    const real = join(home, 'dotfiles', 'claude.json');
    await mkdir(dirname(real), { recursive: true });
    await writeFile(real, JSON.stringify({ numStartups: 1 }));
    const configPath = join(home, '.claude.json');
    await symlink(real, configPath);
    // Claude Code writes its file while the Worker makes the token.
    const changed = { numStartups: 2, projects: { '/work': {} } };
    const deps = hostDeps(worker, { agentDir });
    deps.fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (init?.method === 'POST' && String(input).endsWith('/api/tokens')) await writeFile(real, JSON.stringify(changed));
      return res;
    };

    const res = await createHostApp(deps).request('/host/agents/install', { method: 'POST', body: JSON.stringify({ client: 'claude-code', scopes: ['read'], write: true }) });
    expect(res.status).toBe(200);
    const r = (await res.json()) as AgentInstallResult;
    expect((await lstat(configPath)).isSymbolicLink()).toBe(true);
    const config = JSON.parse(await readFile(real, 'utf8'));
    expect(config).toMatchObject(changed);
    expect(config.mcpServers['email-blast']).toMatchObject({ type: 'stdio' });
    expect(r.backupPath).toBe(`${configPath}.bak-20261217T043000Z`);
    expect(JSON.parse(await readFile(r.backupPath!, 'utf8'))).toEqual(changed);
    expect(await mode(r.backupPath!)).toBe(0o600);
  });

  it('reinstalling replaces the entry and revokes the old token', async () => {
    const first = (await (await install({ client: 'claude-code', scopes: ['read'], write: true })).json()) as AgentInstallResult;
    expect(first.backupPath).toBeNull(); // no file before
    const second = (await (await install({ client: 'claude-code', name: 'Laptop agent', scopes: ['read', 'draft'], write: true })).json()) as AgentInstallResult;
    expect(second.replacedTokenId).toBe(first.tokenId);
    expect(worker.tokens.find((t) => t.id === first.tokenId)!.revokedAt).not.toBeNull();
    expect(worker.tokens.find((t) => t.id === second.tokenId)!.revokedAt).toBeNull();
    const config = JSON.parse(await readFile(join(home, '.claude.json'), 'utf8'));
    expect(Object.keys(config.mcpServers)).toEqual(['email-blast']);
    await install({ client: 'claude-code', scopes: ['read'], write: true });
    expect((await readdir(home)).filter((f) => f.startsWith('.claude.json.bak-')).sort()).toEqual(['.claude.json.bak-20261217T043000Z', '.claude.json.bak-20261217T043000Z-1']);
  });

  it('edits only our table in the Codex TOML', async () => {
    const dir = join(home, '.codex');
    await mkdir(dir);
    const before = [
      'model = "gpt-6"',
      '',
      '[mcp_servers.docs]',
      'command = "docs-mcp"',
      '',
      '[mcp_servers.email-blast]',
      'command = "old"',
      '[mcp_servers.email-blast.env]',
      'EMAIL_BLAST_TOKEN = "leaked-old"',
      '',
      '[profiles.fast]',
      'model = "gpt-6-mini"',
    ].join('\n');
    await writeFile(join(dir, 'config.toml'), before);
    const r = (await (await install({ client: 'codex', scopes: ['read'], write: true })).json()) as AgentInstallResult;
    const text = await readFile(join(dir, 'config.toml'), 'utf8');
    expect(text).toContain('[mcp_servers.docs]\ncommand = "docs-mcp"');
    expect(text).toContain('[profiles.fast]\nmodel = "gpt-6-mini"');
    expect(text).not.toContain('leaked-old');
    expect(text).not.toContain('command = "old"');
    expect(text.match(/\[mcp_servers\.email-blast\]/g)).toHaveLength(1);
    expect(text).toContain(`command = ${JSON.stringify(process.execPath)}`);
    expect(text).toContain(`env = { ELECTRON_RUN_AS_NODE = "1", EMAIL_BLAST_CONFIG = ${JSON.stringify(r.credentialsPath)} }`);
    expect(r.command).toMatch(/^codex mcp add email-blast --env ELECTRON_RUN_AS_NODE=1 --env EMAIL_BLAST_CONFIG=.+ -- /);
  });

  it('write=false leaves the client config alone and returns an entry to paste', async () => {
    const r = (await (await install({ client: 'cursor', scopes: ['read'], write: false })).json()) as AgentInstallResult;
    expect(r).toMatchObject({ written: false, backupPath: null, command: null, configPath: join(home, '.cursor', 'mcp.json') });
    await expect(stat(r.configPath)).rejects.toThrow();
    expect(JSON.parse(r.snippet).mcpServers['email-blast'].env.EMAIL_BLAST_CONFIG).toBe(r.credentialsPath);
    expect(await mode(r.credentialsPath)).toBe(0o600);
  });

  it('rejects bad input and broken configs before making a token', async () => {
    for (const body of [
      { client: 'vim', scopes: ['read'], write: true },
      { client: 'cursor', scopes: ['admin'], write: true },
      { client: 'cursor', scopes: [], write: true },
      { client: 'cursor', scopes: ['read'] },
      { client: 'cursor', name: '', scopes: ['read'], write: true },
    ]) {
      expect((await install(body)).status, JSON.stringify(body)).toBe(400);
    }
    await mkdir(join(home, '.cursor'));
    await writeFile(join(home, '.cursor', 'mcp.json'), '{ "mcpServers": { // comment\n } }');
    const res = await install({ client: 'cursor', scopes: ['read'], write: true });
    expect(res.status).toBe(422);
    expect(worker.calls.filter((c) => c.path === '/api/tokens')).toHaveLength(0);
  });

  it('a Worker refusal keeps its code and status', async () => {
    const deps = hostDeps(worker, { agentDir });
    deps.worker = { url: worker.url, token: 'revoked-device-token' };
    const res = await createHostApp(deps).request('/host/agents/install', { method: 'POST', body: JSON.stringify({ client: 'cursor', scopes: ['read'], write: false }) });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: 'unauthorized' } });
  });

  it('needs the bundled MCP server', async () => {
    const deps = hostDeps(worker, { agentDir: join(home, 'nowhere') });
    const res = await createHostApp(deps).request('/host/agents/install', { method: 'POST', body: JSON.stringify({ client: 'cursor', scopes: ['read'], write: true }) });
    expect(res.status).toBe(503);
  });
});

describe('GET /host/agents', () => {
  it('lists our installs with the token state from the Worker', async () => {
    const a = (await (await install({ client: 'claude-desktop', scopes: ['read'], write: true })).json()) as AgentInstallResult;
    await install({ client: 'cursor', scopes: ['read', 'lists'], write: false });
    await app().request(`/api/tokens/${a.tokenId}`, { method: 'DELETE' });
    const list = (await (await app().request('/host/agents')).json()) as InstalledAgent[];
    expect(list.map((x) => [x.client, x.configured, x.token, x.scopes])).toEqual([
      ['claude-desktop', true, 'revoked', ['read']],
      ['cursor', false, 'active', ['read', 'lists']],
    ]);
    expect(list[0].configPath).toBe(join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
  });
});

describe('client config paths', () => {
  it('follows each client and OS', () => {
    const h = '/home/u';
    expect(clientConfigPath('claude-desktop', 'win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, h)).toBe(join('C:\\Users\\u\\AppData\\Roaming', 'Claude', 'claude_desktop_config.json'));
    expect(clientConfigPath('claude-desktop', 'linux', {}, h)).toBe('/home/u/.config/Claude/claude_desktop_config.json');
    expect(clientConfigPath('codex', 'linux', { CODEX_HOME: '/opt/codex' }, h)).toBe('/opt/codex/config.toml');
    expect(clientConfigPath('cursor', 'win32', {}, h)).toBe(join(h, '.cursor', 'mcp.json'));
  });
});
