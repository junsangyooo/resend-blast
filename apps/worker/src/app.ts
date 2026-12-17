/** The Worker's HTTP surface: public endpoints (unsubscribe, hosted images, provider webhooks) and /api (bearer token). */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from './lib/env';
import { authenticate } from './lib/auth';
import { HttpError, errorResponse } from './lib/http';
import { mailRoutes } from './routes/mail';
import { composeRoutes } from './routes/compose';
import { contentRoutes } from './routes/content';
import { bulkRoutes } from './routes/bulk';
import { aiRoutes } from './routes/ai';
import { notifyRoutes } from './routes/notify';
import { settingsRoutes } from './routes/settings';
import { agentRoutes } from './routes/agents';
import { publicRoutes } from './routes/public';
import { hookRoutes } from './routes/hooks';

export const app = new Hono<AppEnv>();

// Bearer tokens, no cookies: any origin may call /api (agents run outside a browser anyway).
app.use(
  '/api/*',
  cors({
    origin: '*',
    allowHeaders: ['Authorization', 'Content-Type'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    maxAge: 600,
  }),
);

app.get('/api/health', (c) => c.json({ ok: true as const, version: c.env.APP_VERSION }));

// Public: unsubscribe pages and hosted email images. No token; each route validates its own input.
app.route('/', publicRoutes);
// Provider callbacks (Resend, Telegram, Discord). Each verifies its own signature/secret.
app.route('/hooks', hookRoutes);

app.use('/api/*', authenticate);
for (const routes of [mailRoutes, composeRoutes, contentRoutes, bulkRoutes, aiRoutes, notifyRoutes, settingsRoutes, agentRoutes]) {
  app.route('/api', routes);
}

app.notFound((c) =>
  c.req.path.startsWith('/api/') ? errorResponse(new HttpError('not_found', 'No such route', 404)) : c.text('email-blast', 200),
);

app.onError((err) => {
  if (err instanceof HttpError) return errorResponse(err);
  console.error('api error', err);
  return errorResponse(new HttpError('internal', 'Internal error', 500));
});
