/**
 * The host: one Hono app shared by the desktop app (served in-process over app://) and the Linux server
 * (behind its password login). Screens call it with relative URLs; secrets stay here.
 *   /app-config   what the screen needs before anything else
 *   /api/*        proxy to the customer's Worker with the stored token
 *   /host/*       work only the host can do (Cloudflare setup, keys, local AI CLIs, agent install)
 */
import { Hono } from 'hono';
import type { AppConfig } from '@email-blast/api';
import type { HostDeps, HostEnv } from './deps.ts';
import { HostError, hostErrorResponse, readJsonState, toHostError } from './http.ts';
import { STATE } from './keys.ts';
import { proxyToWorker } from './proxy.ts';
import { deviceRevoked, workerConnection } from './worker.ts';
import { setupRoutes } from './routes/setup.ts';
import { domainRoutes } from './routes/domains.ts';
import { connectionRoutes } from './routes/connections.ts';
import { aiRoutes } from './routes/ai.ts';
import { chatRoutes } from './routes/chat.ts';
import { agentRoutes } from './routes/agents.ts';

export function createHostApp(deps: HostDeps) {
  const app = new Hono<HostEnv>();
  app.use('*', async (c, next) => {
    c.set('deps', deps);
    await next();
  });

  app.get('/app-config', async (c) => {
    const [conn, saved] = await Promise.all([workerConnection(deps), readJsonState(deps.state, STATE.setup)]);
    const body: AppConfig = {
      mode: deps.mode,
      version: deps.version,
      configured: conn !== null,
      signedIn: deps.auth ? await deps.auth.signedIn(c.req.raw) : true,
      auth: deps.auth ? deps.auth.kind : 'none',
      setupSaved: saved !== null,
      platform: deps.platform,
      deviceRevoked: conn !== null && (await deviceRevoked(deps)),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  app.all('/api/*', (c) => proxyToWorker(c, deps));

  app.route('/host/setup', setupRoutes);
  app.route('/host/domains', domainRoutes);
  app.route('/host', connectionRoutes);
  app.route('/host/ai', aiRoutes);
  app.route('/host/chat', chatRoutes);
  app.route('/host/agents', agentRoutes);

  app.notFound(() => hostErrorResponse(new HostError('not_found', 'No such route', 404)));
  // One mapping for every router: Worker and Cloudflare failures keep their code and status.
  app.onError((err) => hostErrorResponse(toHostError(err)));
  return app;
}
