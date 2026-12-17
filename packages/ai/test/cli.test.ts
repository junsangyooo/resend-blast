import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cliRunner, cliStatusView } from '../src/cli.ts';
import { AiTaskError, replyDraft } from '../src/index.ts';
import { cliChat } from '../src/kit/cli.ts';
import { runJsonLines } from '../src/kit/cli/run.ts';
import { ApiError } from '../src/kit/core/errors.ts';

// A fake CLI (copied from the ai-api-request kit) prints recorded Claude Code output: no real CLI runs.
// The kit passes only an allowlist of environment variables to the CLI, so a small wrapper script sets the fake's own settings.
const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const FAKE = join(FIX, 'fake-cli.mjs');
const TMP = mkdtempSync(join(tmpdir(), 'ai-cli-test-'));
let n = 0;

function fakeCli(env: Record<string, string>): string {
  const vars = Object.entries(env).map(([k, v]) => `${k}='${v.replace(/'/g, `'\\''`)}'`).join(' ');
  const path = join(TMP, `fake-${n++}.sh`);
  writeFileSync(path, `#!/bin/sh\nexec env ${vars} '${process.execPath}' '${FAKE}' "$@"\n`, { mode: 0o755 });
  return path;
}

const SECRETS = ['ACCESS_PASSWORD', 'SESSION_SECRET', 'WORKER_TOKEN'];
beforeAll(() => chmodSync(FAKE, 0o755));
afterEach(() => {
  for (const k of [...SECRETS, 'ANTHROPIC_API_KEY']) delete process.env[k];
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const MESSAGE = { from: 'a@example.net', subject: 'Hi', text: 'Hello?' };

describe('cliRunner', () => {
  it('returns the CLI answer with tokens and no cost', async () => {
    const out = await replyDraft(cliRunner({ id: 'claude-code', command: fakeCli({ FAKE_CLI_FIXTURE: join(FIX, 'claude-ok.jsonl') }) }), { message: MESSAGE, language: 'ko' });
    expect(out.text).toBe('안녕');
    expect(out.usage).toMatchObject({ via: 'cli', provider: 'anthropic', model: 'claude-haiku-5-5', costUsd: null });
  });

  it('not signed in → cli_login_required', async () => {
    const command = fakeCli({ FAKE_CLI_FIXTURE: join(FIX, 'claude-auth-error.jsonl') });
    const err = await replyDraft(cliRunner({ id: 'claude-code', command }), { message: MESSAGE, language: 'ko' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiTaskError);
    expect(err.alert).toBe('cli_login_required');
  });

  it('runs in a fresh private folder with only allowed environment variables, and removes the folder afterwards', async () => {
    const record = join(TMP, 'record.json');
    const env = join(TMP, 'env.txt');
    for (const k of SECRETS) process.env[k] = `secret-${k}`;
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    // The wrapper writes the environment the kit gave it before its own settings are added.
    const path = join(TMP, 'env-cli.sh');
    writeFileSync(path, `#!/bin/sh\nenv > '${env}'\nexec env FAKE_CLI_FIXTURE='${join(FIX, 'claude-ok.jsonl')}' FAKE_CLI_RECORD='${record}' '${process.execPath}' '${FAKE}' "$@"\n`, { mode: 0o755 });
    await replyDraft(cliRunner({ id: 'claude-code', command: path }), { message: MESSAGE, language: 'ko' });
    const names = readFileSync(env, 'utf8').split('\n').map((l) => l.split('=')[0]);
    for (const k of SECRETS) expect(names).not.toContain(k);
    expect(names).not.toContain('ANTHROPIC_API_KEY'); // subscription mode strips the API key
    expect(names).toContain('PATH');
    const { cwd } = JSON.parse(readFileSync(record, 'utf8')) as { cwd: string };
    expect(cwd).toMatch(/ai-kit-[^/]+\/work$/);
    await new Promise((r) => setTimeout(r, 50));
    expect(() => readFileSync(cwd)).toThrow(/ENOENT/);
  });

  it('not installed → cli_missing', async () => {
    const err = await replyDraft(cliRunner({ id: 'codex', command: join(FIX, 'no-such-cli') }), { message: MESSAGE, language: 'ko' }).catch((e) => e);
    expect(err.alert).toBe('cli_missing');
  });
});

describe('cliStatusView', () => {
  it('reports version and sign-in without a model call', async () => {
    const command = fakeCli({ FAKE_CLI_STATUS_STDOUT: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' }) });
    expect(await cliStatusView('claude-code', { command })).toEqual({ id: 'claude-code', installed: true, signedIn: true, version: '9.9.9', problem: null });
  });

  it('missing CLI', async () => {
    expect(await cliStatusView('codex', { command: join(FIX, 'no-such-cli') })).toMatchObject({ installed: false, problem: 'cli_missing' });
  });
});

describe('codex with built-in tools off: the person\'s own MCP servers are turned off for the run', () => {
  const CODEX_OK = join(FIX, 'codex-ok.jsonl');
  const ask = { messages: [{ role: 'user' as const, content: 'Hi' }] };
  const records = () => {
    const run = join(TMP, `codex-run-${n}.json`);
    const list = join(TMP, `codex-list-${n}.json`);
    return { run, list, read: (p: string) => JSON.parse(readFileSync(p, 'utf8')) as { args: string[]; cwd: string; codex_home?: string | null } };
  };

  it('lists the servers with the same command, environment and folder as the run, and disables all but the app\'s own', async () => {
    const r = records();
    process.env.CODEX_HOME = '/home/someone/.codex-test';
    try {
      const command = fakeCli({
        FAKE_CLI_FIXTURE: CODEX_OK,
        FAKE_CLI_RECORD: r.run,
        FAKE_CLI_MCP_RECORD: r.list,
        FAKE_CLI_MCP_LIST: JSON.stringify([
          { name: 'email-blast', enabled: true },
          { name: 'github', enabled: false },
          { name: 'email_blast', enabled: true },
        ]),
      });
      const out = await cliChat('codex', { ...ask, command, session_id: 'thread-0', extra_args: ['-c', 'mcp_servers.email_blast.command="node"'] });
      expect(out.text).toBe('안녕');
      const run = r.read(r.run);
      const list = r.read(r.list);
      expect(list.args).toEqual(['mcp', 'list', '--json']);
      expect(list.cwd).toBe(run.cwd);
      expect(list.codex_home).toBe('/home/someone/.codex-test');
      const pairs = run.args.flatMap((a, i) => (run.args[i - 1] === '-c' && a.endsWith('.enabled=false') ? [a] : []));
      expect(pairs).toEqual(['mcp_servers.email-blast.enabled=false', 'mcp_servers.github.enabled=false']);
      // Options come before the resume subcommand and the prompt.
      expect(run.args.indexOf('mcp_servers.email-blast.enabled=false')).toBeLessThan(run.args.indexOf('resume'));
      expect(run.args.slice(-3)).toEqual(['resume', 'thread-0', '-']);
      expect(run.args).toContain('mcp_servers.email_blast.command="node"');
    } finally {
      delete process.env.CODEX_HOME;
    }
  });

  it('covers reply and studio drafts through cliRunner too; an empty list adds nothing', async () => {
    const r = records();
    const command = fakeCli({ FAKE_CLI_FIXTURE: CODEX_OK, FAKE_CLI_RECORD: r.run, FAKE_CLI_MCP_RECORD: r.list, FAKE_CLI_MCP_LIST: '[{"name":"send-tools","enabled":true}]' });
    await replyDraft(cliRunner({ id: 'codex', command }), { message: MESSAGE, language: 'ko' });
    expect(r.read(r.run).args).toContain('mcp_servers.send-tools.enabled=false');

    const e = records();
    const quiet = fakeCli({ FAKE_CLI_FIXTURE: CODEX_OK, FAKE_CLI_RECORD: e.run, FAKE_CLI_MCP_LIST: '[]' });
    await cliChat('codex', { ...ask, command: quiet });
    expect(e.read(e.run).args.some((a) => a.includes('enabled=false'))).toBe(false);
  });

  it('fails closed: a failed list, output that is not a list, or a name -c cannot address → no run', async () => {
    const cases: Record<string, string>[] = [
      { FAKE_CLI_MCP_EXIT: '1', FAKE_CLI_MCP_LIST: '' },
      { FAKE_CLI_MCP_LIST: 'Error: config.toml is invalid' },
      { FAKE_CLI_MCP_LIST: '{"servers":[]}' },
      { FAKE_CLI_MCP_LIST: '[{"name":"my.server","enabled":true}]' },
      { FAKE_CLI_MCP_LIST: '[{"enabled":true}]' },
    ];
    for (const env of cases) {
      const r = records();
      const command = fakeCli({ FAKE_CLI_FIXTURE: CODEX_OK, FAKE_CLI_RECORD: r.run, ...env });
      const err = await cliChat('codex', { ...ask, command }).catch((x: unknown) => x);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ kind: 'unsupported', code: 'cli_mcp_check_failed' });
      // The last thing the fake saw was the list, never an exec run.
      expect(r.read(r.run).args).toEqual(['mcp', 'list', '--json']);
    }
    // Through cliRunner it is a plain AI failure, not a missing CLI.
    const failing = fakeCli({ FAKE_CLI_FIXTURE: CODEX_OK, FAKE_CLI_MCP_EXIT: '2' });
    const err = await replyDraft(cliRunner({ id: 'codex', command: failing }), { message: MESSAGE, language: 'ko' }).catch((x: unknown) => x);
    expect(err).toMatchObject({ alert: 'ai_failed' });
  });

  it('a missing codex is still cli_missing; with built-in tools on nothing is listed', async () => {
    const missing = await replyDraft(cliRunner({ id: 'codex', command: join(FIX, 'no-such-cli') }), { message: MESSAGE, language: 'ko' }).catch((x: unknown) => x);
    expect(missing).toMatchObject({ alert: 'cli_missing' });

    const r = records();
    const command = fakeCli({ FAKE_CLI_FIXTURE: CODEX_OK, FAKE_CLI_RECORD: r.run, FAKE_CLI_MCP_RECORD: r.list, FAKE_CLI_MCP_EXIT: '1' });
    await cliChat('codex', { ...ask, command, builtin_tools: 'default' });
    expect(() => readFileSync(r.list)).toThrow(/ENOENT/);
    expect(r.read(r.run).args[0]).toBe('exec');
  });
});

describe('stopping a CLI', () => {
  const hung = (record?: string) => fakeCli({ FAKE_CLI_IGNORE_TERM: '1', FAKE_CLI_SLEEP_MS: '60000', ...(record ? { FAKE_CLI_RECORD: record } : {}) });

  it('a CLI that ignores SIGTERM is killed after the grace period when the run is cancelled', async () => {
    const ac = new AbortController();
    const started = Date.now();
    const { lines, exit } = runJsonLines({ command: hung(), args: [], env: process.env, signal: ac.signal, kill_grace_ms: 150 });
    // Cancel once the CLI is up (its SIGTERM handler is set).
    for await (const line of lines) if (line.type === 'ready') ac.abort();
    const x = await exit;
    expect(x.signal).toBe('SIGKILL');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('the same on timeout', async () => {
    const { lines, exit } = runJsonLines({ command: hung(), args: [], env: process.env, timeout_ms: 1500, kill_grace_ms: 150 });
    const seen: unknown[] = [];
    for await (const line of lines) seen.push(line);
    expect(seen).toEqual([{ type: 'ready' }]);
    const x = await exit;
    expect(x).toMatchObject({ signal: 'SIGKILL', timed_out: true });
  });

  it('an already cancelled run never starts and ends as cancelled', async () => {
    const record = join(TMP, `never-${n}.json`);
    const ac = new AbortController();
    const reason = new Error('stopped by the person');
    ac.abort(reason);
    const command = hung(record);
    await expect(cliChat('claude-code', { messages: [{ role: 'user', content: 'Hi' }], command, signal: ac.signal })).rejects.toBe(reason);
    await expect(cliChat('codex', { messages: [{ role: 'user', content: 'Hi' }], command, signal: ac.signal })).rejects.toBe(reason);
    const { lines, exit } = runJsonLines({ command, args: [], env: process.env, signal: ac.signal });
    for await (const _ of lines) {
      // nothing
    }
    expect(await exit).toMatchObject({ aborted: true, code: null });
    await new Promise((r) => setTimeout(r, 100));
    expect(() => readFileSync(record)).toThrow(/ENOENT/);
  });
});
