/**
 * The `email-blast` command. Subcommands mirror the tool catalog (tools.ts); flags come from each tool's
 * input schema (camelCase field → --kebab-case flag), so the CLI and MCP never drift apart.
 *
 *   email-blast setup --url https://worker.example.com   (token on stdin)
 *   email-blast messages --unread --limit 10
 *   email-blast read <id> --json
 *   email-blast draft-reply <messageId> --text -        (text on stdin)
 *   email-blast <command> --input '{"…":…}'              (whole input as JSON, or - for stdin)
 */
import type { Scope } from '@email-blast/api';
import { callTool, errorOutput } from './call.ts';
import { agentClient, checkWorkerUrl, ConfigError, defaultConfigPath, loadConfig, saveConfig } from './config.ts';
import type { JsonSchema } from './schema.ts';
import { TOOLS, toolsFor, type ToolDef } from './tools.ts';

export interface CliIo {
  out(s: string): void;
  err(s: string): void;
  /** Whole stdin as text. */
  stdin(): Promise<string>;
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

class UsageError extends Error {}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function usage(): string {
  const width = Math.max(...TOOLS.map((t) => t.command.length + (t.args ?? []).join(' ').length + 3));
  const lines = TOOLS.map((t) => {
    const head = `${t.command}${t.args?.length ? ` <${t.args.join('> <')}>` : ''}`;
    return `  ${head.padEnd(width)} ${t.description.split('. ')[0]}`;
  });
  return [
    'Usage: email-blast <command> [args] [--flags] [--json]',
    '',
    'Setup:',
    '  setup --url <worker url>   Save the Worker URL and the token (read from stdin) to ' + defaultConfigPath(),
    '  whoami                     Show the token name and scopes',
    '  tools                      Commands this token may use',
    '',
    'Commands:',
    ...lines,
    '',
    'Flags follow the input fields: email-blast <command> --help. Lists repeat (--to a --to b) or use commas.',
    'Config: EMAIL_BLAST_URL + EMAIL_BLAST_TOKEN, or EMAIL_BLAST_CONFIG, or ' + defaultConfigPath() + ' (mode 0600).',
  ].join('\n');
}

function commandHelp(t: ToolDef): string {
  const req = new Set(t.input.required ?? []);
  const flags = Object.entries(t.input.properties).map(([k, s]) => {
    const kind = s.type === 'array' ? `${s.items.type === 'object' ? 'address' : s.items.type}…` : s.type === 'string' && s.enum ? s.enum.join('|') : s.type;
    return `  --${kebab(k).padEnd(14)} ${kind.padEnd(10)} ${req.has(k) ? '(required) ' : ''}${s.description ?? ''}`;
  });
  return [`email-blast ${t.command}${t.args?.length ? ` <${t.args.join('> <')}>` : ''}`, '', t.description, '', ...flags, `  --${'input'.padEnd(14)} json       Whole input as JSON (- reads stdin)`, `  --${'json'.padEnd(14)}            Print JSON`].join('\n');
}

/** "Name <a@example.com>" or "a@example.com" → { email, name? } */
function member(v: string): { email: string; name?: string } {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(v);
  return m ? { email: m[2].trim(), ...(m[1] ? { name: m[1].replace(/^"|"$/g, '') } : {}) } : { email: v.trim() };
}

function convert(schema: JsonSchema, raw: string, flag: string): unknown {
  switch (schema.type) {
    case 'integer': {
      const n = Number(raw);
      if (!Number.isInteger(n)) throw new UsageError(`--${flag} needs a whole number`);
      return n;
    }
    case 'boolean':
      if (!['true', 'false', '1', '0'].includes(raw)) throw new UsageError(`--${flag} is true or false`);
      return raw === 'true' || raw === '1';
    case 'object':
      return member(raw);
    default:
      return raw;
  }
}

async function parseInput(t: ToolDef, argv: string[], io: CliIo): Promise<{ input: Record<string, unknown>; json: boolean; help: boolean }> {
  const props = t.input.properties;
  const byFlag = new Map(Object.keys(props).map((k) => [kebab(k), k]));
  const input: Record<string, unknown> = {};
  const positional: string[] = [];
  let json = false;
  let help = false;
  let wholeInput: string | null = null;

  const set = async (key: string, raw: string, flag: string) => {
    const s = props[key];
    if (raw === '-' && s.type === 'string') raw = (await io.stdin()).replace(/\n$/, '');
    if (s.type === 'array') {
      const parts = s.items.type === 'object' ? [raw] : raw.split(',').map((p) => p.trim()).filter(Boolean);
      input[key] = [...((input[key] as unknown[] | undefined) ?? []), ...parts.map((p) => convert(s.items, p, flag))];
    } else input[key] = convert(s, raw, flag);
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--help' || a === '-h') help = true;
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      let name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      let value: string | undefined = eq > 0 ? a.slice(eq + 1) : undefined;
      if (name === 'input') {
        wholeInput = value ?? argv[++i] ?? '';
        continue;
      }
      let negate = false;
      if (!byFlag.has(name) && name.startsWith('no-') && byFlag.has(name.slice(3))) {
        negate = true;
        name = name.slice(3);
      }
      const key = byFlag.get(name);
      if (!key) throw new UsageError(`Unknown flag --${name}. See: email-blast ${t.command} --help`);
      if (props[key].type === 'boolean' && value === undefined) {
        input[key] = !negate;
        continue;
      }
      if (value === undefined) {
        if (i + 1 >= argv.length) throw new UsageError(`--${name} needs a value`);
        value = argv[++i];
      }
      await set(key, value, name);
    } else positional.push(a);
  }

  const names = t.args ?? [];
  for (let p = 0; p < positional.length; p++) {
    const key = names[Math.min(p, names.length - 1)];
    if (!key || (p >= names.length && props[key].type !== 'array')) throw new UsageError(`Unexpected argument: ${positional[p]}`);
    await set(key, positional[p], kebab(key));
  }

  if (wholeInput !== null) {
    try {
      const parsed = JSON.parse(wholeInput === '-' ? await io.stdin() : wholeInput) as Record<string, unknown>;
      Object.assign(input, parsed);
    } catch {
      throw new UsageError('--input must be a JSON object');
    }
  }
  return { input, json, help };
}

// ── Human-readable output ─────────────────────────────────────────────────

function scalar(v: unknown): string {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function human(v: unknown, indent = ''): string {
  if (Array.isArray(v)) {
    if (!v.length) return `${indent}(none)`;
    if (v.every((x) => typeof x !== 'object' || x === null)) return `${indent}${v.map(scalar).join(', ')}`;
    return v.map((x) => human(x, `${indent}  `).replace(/^ {2}/, '- ')).join('\n');
  }
  if (typeof v !== 'object' || v === null) return `${indent}${scalar(v)}`;
  const entries = Object.entries(v as Record<string, unknown>);
  const lines: string[] = [];
  let block: string | null = null;
  for (const [k, x] of entries) {
    if (k === 'text' && typeof x === 'string') block = x; // message bodies print last, unindented
    else if (Array.isArray(x) && x.some((y) => typeof y === 'object' && y !== null)) lines.push(`${indent}${k}:`, human(x, `${indent}  `));
    else if (typeof x === 'object' && x !== null && !Array.isArray(x)) lines.push(`${indent}${k}:`, human(x, `${indent}  `));
    else lines.push(`${indent}${k}: ${Array.isArray(x) ? (x.length ? x.map(scalar).join(', ') : '-') : scalar(x)}`);
  }
  if (block !== null) lines.push('', block);
  return lines.join('\n');
}

// ── Commands ──────────────────────────────────────────────────────────────

async function setup(argv: string[], io: CliIo): Promise<number> {
  const i = argv.indexOf('--url');
  const url = i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith('--url='))?.slice(6);
  if (!url) throw new UsageError('setup needs --url <worker url>; the token is read from stdin');
  const config = { url: checkWorkerUrl(url), token: (await io.stdin()).trim() };
  if (!config.token) throw new UsageError('Pipe the token on stdin: email-blast setup --url <url> < token.txt');
  const who = await agentClient(config, io.fetch).whoami();
  const path = io.env.EMAIL_BLAST_CONFIG || defaultConfigPath(io.env);
  await saveConfig(path, config);
  io.out(`Saved ${path} (0600). Token ${who.name}, scopes: ${who.scopes.join(', ')}`);
  return 0;
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (!command || command === 'help' || command === '--help' || command === '-h') {
      io.out(usage());
      return command ? 0 : 2;
    }
    if (command === 'setup') return await setup(rest, io);

    const tool = TOOLS.find((t) => t.command === command);
    if (!tool && command !== 'whoami' && command !== 'tools') throw new UsageError(`Unknown command: ${command}\n\n${usage()}`);
    const parsed = tool ? await parseInput(tool, rest, io) : { input: {}, json: rest.includes('--json'), help: false };
    if (tool && parsed.help) {
      io.out(commandHelp(tool));
      return 0;
    }
    const client = agentClient(await loadConfig(io.env), io.fetch);
    let output: unknown;
    if (command === 'whoami') output = await client.whoami();
    else if (command === 'tools') {
      const scopes: Scope[] = (await client.whoami()).scopes;
      output = toolsFor(scopes).map((t) => ({ command: t.command, tool: t.name, kind: t.kind, scopes: t.scopes.join('+') }));
    } else {
      const outcome = await callTool(tool!, client, parsed.input);
      if (!outcome.ok) {
        const e = outcome.output as { error: string; message: string };
        io.err(parsed.json ? JSON.stringify(outcome.output, null, 2) : `error (${e.error}): ${e.message}`);
        return 1;
      }
      output = outcome.output;
    }
    io.out(parsed.json ? JSON.stringify(output, null, 2) : human(output));
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(e.message);
      return 2;
    }
    const out = e instanceof ConfigError ? { error: 'config', message: e.message } : errorOutput(e);
    io.err(`error (${out.error}): ${out.message}`);
    return 1;
  }
}
