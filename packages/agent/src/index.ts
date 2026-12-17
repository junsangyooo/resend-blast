/**
 * @email-blast/agent — tools for agents: the catalog (shared with the in-app AI chat), the MCP stdio server
 * (src/mcp.ts → dist/mcp.cjs) and the `email-blast` CLI (src/cli.ts → dist/cli.cjs).
 *
 * This entry exports only what the host (desktop and Linux server) uses: the in-app chat runs the catalog's tools,
 * and the Agents settings write the MCP/CLI config. The bundles start from their own files (scripts/build.mjs) and
 * tests import the module files directly.
 */
export { toolsFor, type ToolDef } from './tools.ts';
export { callTool, errorOutput, type ToolOutcome } from './call.ts';
export { validateInput } from './schema.ts';
export { configDir, saveConfig, writePrivateFile, type StoredAgentConfig } from './config.ts';
export { SERVER_NAME, type ToolEvent } from './mcp-server.ts';
