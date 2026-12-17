/**
 * Node-only: run the person's own Claude Code / Codex login instead of an API key (the kit's CLI runner).
 * Used by the host for work a person starts; the Worker never imports this file.
 */
import { CLI_PROVIDER, type CliId, type CliStatusView } from '@email-blast/api';
import { cliChat, cliStatus } from './kit/cli.ts';
import { catalog } from './kit/generated/catalog.ts';
import { AiTaskError, toAiTaskError } from './tasks/errors.ts';
import type { AiRunner } from './tasks/runner.ts';

/** The host's in-app chat streams a CLI run itself (with our MCP server attached through extra_args). */
export { cliStream, type CliEvent, type CliRequest } from './kit/cli.ts';


/** Each CLI's executable name (the host finds where it is installed). */
export const CLI_COMMAND = { 'claude-code': catalog.cli['claude-code']!.command, codex: catalog.cli.codex!.command } as const satisfies Record<CliId, string>;

/** Not found in any directory the host searches: answered without running anything. */
export const cliMissingView = (id: CliId): CliStatusView => ({ id, installed: false, signedIn: null, version: null, problem: 'cli_missing' });

/** Windows, npm install only (a .cmd shim, never run): reinstall with the official installer. */
export const cliShimView = (id: CliId): CliStatusView => ({ id, installed: true, signedIn: null, version: null, problem: 'cli_npm_shim' });

export interface CliTarget {
  id: CliId;
  /** A model the CLI accepts; absent = the CLI's default. */
  model?: string;
  /** Executable path (tests point this at a fake CLI). */
  command?: string;
  timeoutMs?: number;
}

/** A runner over the CLI: built-in tools off, an empty working folder, no saved session, subscription login. */
export function cliRunner(target: CliTarget): AiRunner {
  return async (call) => {
    let result;
    try {
      result = await cliChat(target.id, {
        system: call.system,
        messages: [{ role: 'user', content: call.prompt }],
        ...(target.model ? { model: target.model } : {}),
        max_output_tokens: call.maxOutputTokens,
        ...(call.effort ? { effort: call.effort } : {}),
        persist: false,
        command: target.command,
        timeout_ms: target.timeoutMs ?? 180_000,
        signal: call.signal,
      });
    } catch (e) {
      throw toAiTaskError(e, 'cli');
    }
    if (!result.text.trim()) throw new AiTaskError('ai_failed', 'Empty answer', true);
    return {
      text: result.text,
      usage: {
        via: 'cli',
        provider: CLI_PROVIDER[target.id],
        model: result.model ?? target.model ?? target.id,
        inputTokens: result.usage?.input_tokens ?? 0,
        outputTokens: result.usage?.output_tokens ?? 0,
        costUsd: null,
      },
    };
  };
}

/** Installed and signed in? Runs only `--version` and the CLI's own status command: no model call, no cost. */
export async function cliStatusView(id: CliId, opts: { command?: string } = {}): Promise<CliStatusView> {
  let s;
  try {
    s = await cliStatus(id, opts);
  } catch {
    // spawn can throw before the process exists (Windows EINVAL for a .cmd, a bad path): a status, not a failed list.
    return { id, installed: true, signedIn: null, version: null, problem: 'cli_check_failed' };
  }
  const signedIn = s.installed ? (s.logged_in ?? null) : null;
  return {
    id,
    installed: s.installed,
    signedIn,
    version: s.version ?? null,
    problem: !s.installed ? 'cli_missing' : signedIn === false ? 'cli_login_required' : null,
  };
}
