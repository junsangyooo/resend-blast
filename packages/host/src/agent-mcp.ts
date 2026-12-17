/**
 * How to start our MCP server (packages/agent, bundled to <agentDir>/mcp.cjs) with this host's own Node:
 * the desktop runs its Electron binary as Node (ELECTRON_RUN_AS_NODE=1; the RunAsNode fuse must stay on),
 * the Linux server its node. Used by agent install (client MCP entries) and the chat's local CLI mode.
 */
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { HostDeps } from './deps.ts';
import { HostError } from './http.ts';

export interface McpLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export async function mcpLaunch(deps: HostDeps): Promise<McpLaunch> {
  const script = join(deps.resources.agentDir, 'mcp.cjs');
  try {
    await access(script);
  } catch {
    throw new HostError('not_configured', `Agent bundle missing: ${script} (pnpm --filter @email-blast/agent build)`, 503);
  }
  return { command: process.execPath, args: [script], env: deps.mode === 'desktop' ? { ELECTRON_RUN_AS_NODE: '1' } : {} };
}
