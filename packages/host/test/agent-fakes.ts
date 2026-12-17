/**
 * Fakes for the chat and agent-install tests: a Worker API over real HTTP on 127.0.0.1 (the MCP server runs
 * in its own process in the CLI test, so a fetch stub could not reach it) and host deps around it.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AccessToken, Approval, MessageDetail, Scope } from '@email-blast/api';
import type { HostDeps } from '../src/index.ts';
import { memoryStore } from './memory-store.ts';

export const ADMIN_TOKEN = 'admin-token';

export const MESSAGE: MessageDetail = {
  id: 'm1',
  threadId: 't1',
  direction: 'in',
  folder: 'inbox',
  from: { address: 'harin@brightlab.example', name: 'Harin' },
  ourAddress: 'help@example.com',
  ourDomain: 'example.com',
  ourLocalPart: 'help',
  counterparty: 'harin@brightlab.example',
  subject: 'Workshop seats',
  preview: 'Can we book 12 seats?',
  date: '2026-12-16T01:42:00.000Z',
  hasAttachments: false,
  read: false,
  replied: false,
  auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  bulk: false,
  sendId: null,
  labelIds: [],
  hasAiDraft: false,
  messageId: '<q1@brightlab.example>',
  inReplyTo: null,
  references: [],
  to: ['help@example.com'],
  cc: [],
  size: 200,
  headerDate: null,
};

const RAW = 'From: Harin <harin@brightlab.example>\r\nTo: help@example.com\r\nSubject: Workshop seats\r\n\r\nCan we book 12 seats?\r\n';

export interface Call {
  method: string;
  path: string;
  auth: string;
  body: unknown;
}

export interface FakeWorker {
  url: string;
  calls: Call[];
  tokens: (AccessToken & { token: string })[];
  approvals: Approval[];
  close(): Promise<void>;
}

export async function startFakeWorker(): Promise<FakeWorker> {
  const calls: Call[] = [];
  const tokens: (AccessToken & { token: string })[] = [];
  const approvals: Approval[] = [];
  let seq = 0;

  const server: Server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const auth = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    calls.push({ method: req.method ?? 'GET', path: u.pathname, auth, body });
    const send = (status: number, v: unknown, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type });
      res.end(typeof v === 'string' ? v : JSON.stringify(v));
    };
    const agent = tokens.find((t) => t.token === auth && !t.revokedAt);
    const scopes: Scope[] | null = auth === ADMIN_TOKEN ? ['read', 'draft', 'send', 'lists', 'admin'] : agent ? agent.scopes : null;
    if (!scopes) return send(401, { error: { code: 'unauthorized', message: 'Invalid token' } });
    const need = (s: Scope) => scopes.includes(s) || scopes.includes('admin');
    const route = `${req.method} ${u.pathname}`;

    if (route === 'GET /api/whoami') return send(200, { actor: agent ? `agent:${agent.name}` : 'app', scopes });
    if (route === 'GET /api/tokens' && need('admin')) return send(200, tokens.map(({ token: _t, ...rest }) => rest));
    if (route === 'POST /api/tokens' && need('admin')) {
      const t = { id: `tok${++seq}`, name: body.name, scopes: body.scopes, createdAt: '2026-12-17T00:00:00.000Z', lastUsedAt: null, revokedAt: null, token: `eb_secret_${seq}` };
      tokens.push(t);
      return send(201, t);
    }
    const revoke = /^DELETE \/api\/tokens\/(.+)$/.exec(route);
    if (revoke && need('admin')) {
      const t = tokens.find((x) => x.id === revoke[1]);
      if (!t) return send(404, { error: { code: 'not_found', message: 'Token not found' } });
      t.revokedAt ??= '2026-12-17T01:00:00.000Z';
      return send(200, { ok: true });
    }
    if (route === 'GET /api/messages' && need('read')) return send(200, { items: [MESSAGE], nextCursor: null });
    if (route === 'GET /api/messages/m1' && need('read')) return send(200, MESSAGE);
    if (route === 'GET /api/messages/m1/raw' && need('read')) return send(200, RAW, 'message/rfc822');
    if (route === 'PATCH /api/messages/m1' && need('read')) return send(200, { ...MESSAGE, ...body });
    if (route === 'POST /api/outbox' && need('draft')) {
      const a: Approval = {
        id: `ap${approvals.length + 1}`,
        kind: 'outbox',
        status: 'pending',
        draftId: `d${approvals.length + 1}`,
        messageId: null,
        summary: '',
        draftText: body.text,
        draftHtml: body.html ?? null,
        to: body.to,
        cc: body.cc ?? [],
        bcc: body.bcc ?? [],
        from: body.from,
        fromName: body.fromName ?? null,
        subject: body.subject,
        attachments: [],
        forwardOf: null,
        original: null,
        contentHash: 'hash',
        decidedVia: null,
        createdAt: '2026-12-17T00:00:00.000Z',
        decidedAt: null,
      };
      approvals.push(a);
      return send(200, a);
    }
    if (route === 'GET /api/approvals' && need('read')) return send(200, approvals.filter((a) => u.searchParams.get('status') === 'all' || a.status === 'pending'));
    const decide = /^POST \/api\/approvals\/(.+)$/.exec(route);
    if (decide && need('admin')) {
      const a = approvals.find((x) => x.id === decide[1]);
      if (!a) return send(404, { error: { code: 'not_found', message: 'Approval not found' } });
      if (a.status !== 'pending') return send(409, { error: { code: 'conflict', message: 'Already decided' } });
      a.status = body.decision === 'approve' ? 'sent' : 'rejected';
      if (body.text) a.draftText = body.text;
      return send(200, a);
    }
    if (route === 'POST /api/send' && need('send')) return send(200, { message: { ...MESSAGE, id: 'out1', direction: 'out' }, via: 'resend' });
    return send(scopes.length ? 403 : 404, { error: { code: 'forbidden', message: `Not allowed: ${route}` } });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    tokens,
    approvals,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

/** `cliDirs`: where the AI CLIs are looked for; none by default, so a CLI on this machine never runs in a test. */
export function hostDeps(worker: FakeWorker, opts: { agentDir: string; state?: Record<string, string>; secrets?: Record<string, string>; platform?: HostDeps['platform']; cliDirs?: string[] }): HostDeps {
  return {
    mode: 'desktop',
    version: '0.0.0-test',
    platform: opts.platform ?? 'darwin',
    secrets: memoryStore(opts.secrets),
    state: memoryStore(opts.state),
    resources: { workerDir: opts.agentDir, migrationsDir: opts.agentDir, agentDir: opts.agentDir },
    worker: { url: worker.url, token: ADMIN_TOKEN },
    cliDirs: Promise.resolve(opts.cliDirs ?? []),
    now: () => new Date('2026-12-17T04:30:00.000Z'),
  };
}

/** Read an NDJSON response into objects. */
export async function lines<T>(res: Response): Promise<T[]> {
  return (await res.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}
