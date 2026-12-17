/**
 * Entry: the MCP stdio server (bundled to dist/mcp.cjs, run with plain node or ELECTRON_RUN_AS_NODE=1).
 * Config: see config.ts. EMAIL_BLAST_TOOLS / EMAIL_BLAST_EVENTS: see mcp-server.ts.
 */
import { agentClient, loadConfig } from './config.ts';
import { createMcpHandler, fileEvents, serveStdio } from './mcp-server.ts';

async function main(): Promise<void> {
  const env = process.env;
  const client = await loadConfig(env).then(
    (config) => agentClient(config),
    (e: Error) => {
      process.stderr.write(`email-blast mcp: ${e.message}\n`);
      return { error: e.message };
    },
  );
  const only = env.EMAIL_BLAST_TOOLS ? env.EMAIL_BLAST_TOOLS.split(',').map((s) => s.trim()).filter(Boolean) : null;
  await serveStdio(createMcpHandler({ client, only, onEvent: env.EMAIL_BLAST_EVENTS ? fileEvents(env.EMAIL_BLAST_EVENTS) : undefined }));
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    process.stderr.write(`email-blast mcp: ${(e as Error).message}\n`);
    process.exit(1);
  },
);
