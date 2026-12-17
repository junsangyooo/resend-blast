import { mkdtemp, readFile, stat, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli-main.ts';
import { loadConfig } from '../src/config.ts';
import { fakeWorker } from './fake-worker.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'eb-agent-cli-'));
});

function io(env: Record<string, string | undefined>, stdin = '') {
  const w = fakeWorker();
  const out: string[] = [];
  const err: string[] = [];
  return {
    ...w,
    out,
    err,
    io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s), stdin: async () => stdin, env: { XDG_CONFIG_HOME: dir, ...env }, fetch: w.fetch },
  };
}

const ENV = { EMAIL_BLAST_URL: 'https://worker.example.com', EMAIL_BLAST_TOKEN: 'agent-token' };

describe('email-blast CLI', () => {
  it('maps flags and positionals from the tool schema and prints JSON', async () => {
    const t = io(ENV);
    expect(await runCli(['messages', '--unread', '--limit', '5', '--from=brightlab', '--json'], t.io)).toBe(0);
    expect(t.calls[0].query.toString()).toBe('unread=1&from=brightlab&limit=5');
    expect(JSON.parse(t.out[0])).toMatchObject({ nextCursor: 'c2', items: [{ id: 'm1' }] });

    const r = io(ENV);
    expect(await runCli(['read', 'm1'], r.io)).toBe(0);
    expect(r.out[0]).toContain('subject: Workshop seats');
    expect(r.out[0].endsWith('Hello & welcome\nCan we book 12 seats?')).toBe(true);
  });

  it('takes lists by repeat or comma, booleans with --no-, text from stdin', async () => {
    const t = io(ENV, 'Line one\nLine two\n');
    const code = await runCli(['draft', '--from', 'help@example.com', '--to', 'a@example.net,b@example.net', '--to', 'c@example.net', '--subject', 'Hi', '--text', '-'], t.io);
    expect(code).toBe(0);
    expect(t.calls[0].body).toMatchObject({ to: ['a@example.net', 'b@example.net', 'c@example.net'], text: 'Line one\nLine two' });
    expect(t.out[0]).toContain('approvalId: ap1');

    const m = io(ENV);
    expect(await runCli(['mark-read', 'm1', '--no-read'], m.io)).toBe(0);
    expect(m.calls[0].body).toEqual({ read: false });
  });

  it('accepts the whole input as JSON', async () => {
    const t = io(ENV);
    expect(await runCli(['draft-reply', '--input', '{"messageId":"m1","text":"Yes"}'], t.io)).toBe(0);
    expect(t.calls.find((c) => c.path === '/api/outbox')!.body).toMatchObject({ replyToId: 'm1', text: 'Yes' });
  });

  it('usage errors exit 2, tool errors exit 1 with the reason', async () => {
    const t = io(ENV);
    expect(await runCli(['messages', '--colour', 'red'], t.io)).toBe(2);
    expect(t.err[0]).toContain('Unknown flag --colour');
    expect(await runCli(['nope'], t.io)).toBe(2);
    expect(await runCli(['read', 'missing'], t.io)).toBe(1);
    expect(t.err.at(-1)).toBe('error (not_found): Message not found');
    expect(await runCli(['draft', '--to', 'x'], t.io)).toBe(1);
    expect(t.err.at(-1)).toContain('from: required');
    expect(t.calls.some((c) => c.path === '/api/outbox')).toBe(false);
  });

  it('says how to connect when there is no config', async () => {
    const t = io({});
    expect(await runCli(['messages'], t.io)).toBe(1);
    expect(t.err[0]).toContain('No connection');
  });

  it('setup checks the token and writes a 0600 config; loadConfig refuses wider files', async () => {
    const t = io({}, 'agent-token\n');
    expect(await runCli(['setup', '--url', 'https://worker.example.com/'], t.io)).toBe(0);
    const path = join(dir, 'email-blast', 'agent.json');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ url: 'https://worker.example.com', token: 'agent-token' });
    expect(t.out[0]).toContain('scopes: read, draft');
    expect(await loadConfig({ XDG_CONFIG_HOME: dir })).toMatchObject({ url: 'https://worker.example.com', token: 'agent-token' });

    await chmod(path, 0o644);
    await expect(loadConfig({ XDG_CONFIG_HOME: dir })).rejects.toThrow('chmod 600');
    const bad = join(dir, 'other.json');
    await writeFile(bad, '{"url":"http://mail.example.com","token":"x"}', { mode: 0o600 });
    await expect(loadConfig({ EMAIL_BLAST_CONFIG: bad })).rejects.toThrow('https://');

    const wrong = io({}, 'wrong\n');
    expect(await runCli(['setup', '--url', 'https://worker.example.com'], wrong.io)).toBe(1);
    expect(wrong.err[0]).toBe('error (unauthorized): Invalid token');
  });
});
