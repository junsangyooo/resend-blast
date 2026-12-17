/**
 * /host/ai — AI work a person starts on this machine: local CLI status, the model list for a key, studio /
 * text email drafts and reply drafts. Runs with the stored API key (SECRET.aiKey) or a local CLI, as chosen
 * in STATE.ai or by the request's `via`. Usage goes back to the screen, and each API key call is also reported
 * to the Worker's usage table (POST /api/ai/usage, best effort) so it counts toward the budget. A local CLI runs
 * on the person's subscription and is not reported. A closed request stops the CLI it started.
 */
import { Hono } from 'hono';
import {
  AI_LIMITS,
  CLI_IDS,
  isAiKey,
  isAiProvider,
  type AiModelOption,
  type AiProvider,
  type AiTarget,
  type AiTask,
  type AiUsageInput,
  type AiUsageReport,
  type AiVia,
  type ApiClient,
  type CliId,
  type CliStatusView,
  type DraftEmailInput,
  type DraftEmailResult,
  type ReplyDraftInput,
  type ReplyDraftResult,
} from '@email-blast/api';
import { AiTaskError, apiRunner, draftEmail, extractMailText, listModels, MAIL_TEXT_MAX_BYTES, replyDraft, type AiRunner } from '@email-blast/ai';
import { CLI_COMMAND, cliMissingView, cliRunner, cliShimView, cliStatusView } from '@email-blast/ai/cli';
import { locateCli, type CliLocation } from '../cli-path.ts';
import { brandFromSettings } from '@email-blast/core/brand';
import type { HostDeps, HostEnv } from '../deps.ts';
import { HostError, invalid, notConfigured, readBody } from '../http.ts';
import { SECRET } from '../keys.ts';
import { requireWorker } from '../worker.ts';
import { aiHostError, MODELS_TIMEOUT_MS, noKeyOnDevice, readAiConfig } from '../ai-config.ts';

export const aiRoutes = new Hono<HostEnv>();

const { turns: MAX_TURNS, turnChars: MAX_TURN_CHARS, instruction: MAX_INSTRUCTION } = AI_LIMITS;
const API_TIMEOUT_MS = 120_000;

function isProvider(v: unknown): v is AiProvider {
  return isAiProvider(v);
}

/**
 * Report one API key call to the Worker's usage (it prices the call itself). Best effort: the person's answer
 * never waits for it or fails because of it. Also used by the chat in API key mode.
 */
export function reportApiUsage(worker: ApiClient, input: AiUsageInput): void {
  worker.reportAiUsage(input).catch((e: unknown) => console.error(`AI usage report (${input.task}) failed: ${e instanceof Error ? e.message : String(e)}`));
}

/**
 * The runner for this request: the request's via/cli, else what /host/connections/ai stored. Every call gets the
 * request's signal (a closed request stops a local CLI); API key calls are reported as `task`, billed failures too.
 */
async function runnerFor(deps: HostDeps, target: Partial<AiTarget>, use: { task: AiTask; worker: ApiClient; signal: AbortSignal }): Promise<{ run: AiRunner; via: AiVia }> {
  const config = await readAiConfig(deps);
  const via = target.via ?? config?.via;
  const withSignal = (run: AiRunner, report?: (u: AiUsageReport) => void): AiRunner => async (call) => {
    try {
      const answer = await run({ ...call, signal: call.signal ? AbortSignal.any([call.signal, use.signal]) : use.signal });
      report?.(answer.usage);
      return answer;
    } catch (e) {
      if (e instanceof AiTaskError && e.usage) report?.(e.usage);
      throw e;
    }
  };
  if (via === 'cli') {
    const cli = target.cli ?? config?.cli ?? null;
    if (!cli || !CLI_IDS.includes(cli)) throw notConfigured('No local CLI chosen', 'cli_missing');
    const at = await locateCli(deps, CLI_COMMAND[cli]);
    if (at?.kind !== 'exe') throw notConfigured(at ? cliShimMessage(at.path) : 'Local CLI not installed', 'cli_missing');
    return { via: 'cli', run: withSignal(cliRunner({ id: cli, command: at.path, model: (config?.via === 'cli' && config.cli === cli ? config.model : null) ?? undefined })) };
  }
  if (via !== 'api' && via !== undefined) throw invalid("via must be 'api' or 'cli'");
  // The key is entered per device: on another device the Worker has it, but this host does not.
  const key = await deps.secrets.get(SECRET.aiKey);
  if (!key) throw noKeyOnDevice();
  if (!config || !isProvider(config.provider) || !config.model) throw notConfigured('No AI API key connected');
  const { provider, model } = config;
  // Priced by the configured model (the one the screen's cost used), not the dated id a provider may echo back.
  const report = (u: AiUsageReport) => reportApiUsage(use.worker, { task: use.task, provider, model, inputTokens: u.inputTokens, outputTokens: u.outputTokens });
  return { via: 'api', run: withSignal(apiRunner({ provider, model, apiKey: key, timeoutMs: API_TIMEOUT_MS }), report) };
}

/**
 * The CLI reply draft running on each host. One at a time: paging through mail with drafts on open would start a
 * `claude -p` per message. A newer request stops the older one, which answers 409 conflict.
 */
const replyRuns = new WeakMap<HostDeps, AbortController>();
const replaced = () => new HostError('conflict', 'A newer reply draft replaced this one', 409);

function checkTarget(b: Partial<AiTarget>): void {
  if (b.via !== undefined && b.via !== 'api' && b.via !== 'cli') throw invalid("via must be 'api' or 'cli'");
  if (b.cli !== undefined && !CLI_IDS.includes(b.cli)) throw invalid('Unknown cli');
}

/** A Windows npm install: its .cmd shim is never run (cli-path.ts). */
export const cliShimMessage = (path: string) => `${path} is an npm shim, which this app does not run; reinstall the CLI with its official installer`;

/** The status for where a CLI was found: only a real executable is run (`--version` and its status command). */
export function cliStatusAt(id: CliId, at: CliLocation | null): Promise<CliStatusView> {
  if (!at) return Promise.resolve(cliMissingView(id));
  if (at.kind === 'shim') return Promise.resolve(cliShimView(id));
  return cliStatusView(id, { command: at.path });
}

/** Looked up in the login shell's PATH and the installers' folders (cli-path.ts); a CLI in none of them is not run. */
aiRoutes.get('/cli', async (c) => {
  const deps = c.get('deps');
  const views = await Promise.all(CLI_IDS.map(async (id) => cliStatusAt(id, await locateCli(deps, CLI_COMMAND[id]))));
  return c.json<CliStatusView[]>(views);
});

/** Models for a key: the given one (before connecting) or the stored one. Free: no tokens are used. */
aiRoutes.post('/models', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<{ provider?: unknown; key?: unknown }>(c.req);
  if (!isProvider(b.provider)) throw invalid("provider must be 'anthropic' or 'openai'");
  if (b.key !== undefined && (typeof b.key !== 'string' || !isAiKey(b.key))) throw invalid('key', 'ai_key_invalid');
  const key = typeof b.key === 'string' ? b.key.trim() : await deps.secrets.get(SECRET.aiKey);
  if (!key) throw noKeyOnDevice();
  try {
    const models = await listModels({ provider: b.provider, api_key: key, timeout_ms: MODELS_TIMEOUT_MS });
    return c.json<AiModelOption[]>(models.map((m) => ({ id: m.id, name: m.name ?? m.id, known: m.known })));
  } catch (e) {
    throw aiHostError(e);
  }
});

aiRoutes.post('/draft-email', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<DraftEmailInput>>(c.req);
  checkTarget(b);
  const kind = b.kind ?? 'studio';
  if (kind !== 'studio' && kind !== 'text') throw invalid("kind must be 'studio' or 'text'");
  const turns = b.messages;
  if (
    !Array.isArray(turns) ||
    turns.length === 0 ||
    turns.length > MAX_TURNS ||
    !turns.every((t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string' && t.content.length <= MAX_TURN_CHARS)
  ) {
    throw invalid(`messages must be 1–${MAX_TURNS} turns of up to ${MAX_TURN_CHARS} characters`);
  }
  const last = turns[turns.length - 1]!;
  if (last.role !== 'user' || !last.content.trim()) throw invalid('The last turn must be the person’s request');
  const worker = await requireWorker(deps);
  const { run } = await runnerFor(deps, b, { task: 'draft_email', worker, signal: c.req.raw.signal });
  const settings = await worker.settings();
  const brand = brandFromSettings(settings.brand);
  try {
    const out = await draftEmail(run, {
      kind,
      brief: last.content,
      history: turns.slice(0, -1).map((t) => ({ role: t.role, content: t.content })),
      previous: b.currentSpec,
      brand: { companyName: brand.identity.companyName, colors: brand.email.colors },
    });
    const spec = out.kind === 'studio' ? out.spec : { subject: out.subject, text: out.text };
    return c.json<DraftEmailResult>({ spec, note: out.note, usage: out.usage });
  } catch (e) {
    throw aiHostError(e);
  }
});

aiRoutes.post('/reply-draft', async (c) => {
  const deps = c.get('deps');
  const b = await readBody<Partial<ReplyDraftInput>>(c.req);
  checkTarget(b);
  if (typeof b.messageId !== 'string' || !/^[0-9A-Za-z_-]{1,64}$/.test(b.messageId)) throw invalid('messageId');
  if (b.instruction !== undefined && (typeof b.instruction !== 'string' || b.instruction.length > MAX_INSTRUCTION)) {
    throw invalid(`instruction must be text up to ${MAX_INSTRUCTION} characters`);
  }
  const worker = await requireWorker(deps);
  const mine = new AbortController();
  const signal = AbortSignal.any([c.req.raw.signal, mine.signal]);
  const { run, via } = await runnerFor(deps, b, { task: 'reply', worker, signal });
  if (via === 'cli') {
    replyRuns.get(deps)?.abort(replaced());
    replyRuns.set(deps, mine);
  }
  try {
    const [message, settings] = await Promise.all([worker.getMessage(b.messageId), worker.settings()]);
    if (message.direction !== 'in') throw invalid('Only received mail gets a reply draft');
    const [raw, thread] = await Promise.all([worker.getRaw(message.id), worker.getThread(message.threadId)]);
    const text = extractMailText(new Uint8Array(await raw.slice(0, MAIL_TEXT_MAX_BYTES).arrayBuffer()));
    const earlier = thread.items.filter((m) => m.id !== message.id && m.date <= message.date).slice(-6);
    let out;
    try {
      out = await replyDraft(run, {
        message: { from: message.from.address, fromName: message.from.name, to: message.ourAddress, subject: message.subject, date: message.date, text },
        thread: earlier.map((m) => ({ direction: m.direction, from: m.from.address, date: m.date, text: m.preview ?? m.subject })),
        instruction: b.instruction?.trim() || null,
        language: settings.workspace.language,
      });
    } catch (e) {
      throw mine.signal.aborted ? replaced() : aiHostError(e);
    }
    return c.json<ReplyDraftResult>({ text: out.text, usage: out.usage });
  } finally {
    if (replyRuns.get(deps) === mine) replyRuns.delete(deps);
  }
});
