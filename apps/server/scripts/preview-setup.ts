/**
 * Setup screen preview server, development only (never imported by src/, not part of any build):
 * the server app (createServerApp) over the host's in-memory fakes, serving packages/ui/dist.
 *
 *   corepack pnpm@10.34.10 --filter @email-blast/ui build
 *   npx tsx apps/server/scripts/preview-setup.ts [scenario] [step]    # prints the URL (PORT=0 picks a free port)
 *   curl -X POST 'http://127.0.0.1:<port>/preview/reset?scenario=r2'  # switch state (scenarios: preview-fakes.ts)
 *   PREVIEW_MODE=server …                                          # as the Linux server build (no local AI CLI)
 *   curl -X POST http://127.0.0.1:<port>/preview/enable-r2            # R2 on: the retry resumes provisioning
 *   curl -X POST http://127.0.0.1:<port>/preview/arrive               # the receive test's mail arrives
 *   EMAIL_BLAST_UI_URL=http://127.0.0.1:<port>/ node scripts/capture.mjs out.png   # in apps/desktop
 *
 * Listens on 127.0.0.1 only. Every request is signed in (the preview has no password screen).
 */
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import path from 'node:path';
import { serveUi } from '@email-blast/host';
import { memoryStore } from '@email-blast/host/testing';
import { createServerApp } from '../src/app';
import { SESSION_COOKIE, createSessions } from '../src/session';
import { SCENARIOS, createPreview, deliverTestMail, previewToken, type Preview, type Scenario } from './preview-fakes';

const uiDir = path.resolve(import.meta.dirname, '../../../packages/ui/dist');

const isScenario = (s: string | undefined): s is Scenario => (SCENARIOS as readonly string[]).includes(s ?? '');
const stepOf = (s: string | undefined) => (s && /^[1-9]$/.test(s) ? Number(s) : undefined);

const sessions = createSessions({ secret: 'preview-session-secret', password: 'preview', store: memoryStore() });
const cookie = `${SESSION_COOKIE}=${await sessions.create('preview')}`;

const first = process.argv[2];
if (first !== undefined && !isScenario(first)) {
  console.error(`unknown scenario ${first}; one of: ${SCENARIOS.join(', ')}`);
  process.exit(1);
}
let current: Preview = await createPreview(first ?? 'fresh', stepOf(process.argv[3]));

const server = createServerApp({
  host: { fetch: (req) => current.host.fetch(req) },
  password: 'preview',
  sessions,
  secureCookies: false,
  serveStatic: (p) => serveUi(uiDir, p),
});

const app = new Hono();
app.post('/preview/reset', async (c) => {
  const scenario = c.req.query('scenario');
  if (!isScenario(scenario)) return c.json({ error: { code: 'invalid', message: `scenario: ${SCENARIOS.join(', ')}` } }, 400);
  current = await createPreview(scenario, stepOf(c.req.query('step')));
  return c.json({ ok: true, scenario, token: previewToken });
});
app.post('/preview/enable-r2', (c) => {
  current.fakes.cf.state.r2Enabled.add('acc1');
  return c.json({ ok: true });
});
app.post('/preview/arrive', async (c) => c.json({ ok: await deliverTestMail(current) }));
// Everything else: the real server app, signed in.
app.all('*', (c) => {
  const headers = new Headers(c.req.raw.headers);
  headers.set('cookie', cookie);
  return server.fetch(new Request(c.req.raw, { headers }));
});

serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 0), hostname: '127.0.0.1' }, (info) => {
  console.log(`setup preview on http://127.0.0.1:${info.port}/ (scenario ${current.scenario}; UI ${uiDir})`);
});
