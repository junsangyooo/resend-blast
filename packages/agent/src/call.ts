/** Run one catalog tool with input checking and a uniform outcome (MCP, CLI and the in-app chat all use it). */
import { ApiError, type ApiClient } from '@email-blast/api';
import { validateInput } from './schema.ts';
import type { ToolDef } from './tools.ts';

export interface ToolOutcome {
  ok: boolean;
  /** The tool's result, or `{ error, message, status?, alert? }` when not ok. */
  output: unknown;
}

export function errorOutput(e: unknown): { error: string; message: string; status?: number; alert?: string } {
  if (e instanceof ApiError) {
    const message = e.code === 'network' ? `Cannot reach the Worker: ${e.message}` : e.message;
    return { error: e.code, message, ...(e.status !== null ? { status: e.status } : {}), ...(e.alert ? { alert: e.alert } : {}) };
  }
  return { error: 'internal', message: e instanceof Error ? e.message : String(e) };
}

export async function callTool(tool: ToolDef, client: ApiClient, input: unknown): Promise<ToolOutcome> {
  const errors = validateInput(tool.input, input);
  if (errors.length) return { ok: false, output: { error: 'invalid', message: errors.join('; ') } };
  try {
    return { ok: true, output: await tool.run(client, (input ?? {}) as Record<string, unknown>) };
  } catch (e) {
    return { ok: false, output: errorOutput(e) };
  }
}
