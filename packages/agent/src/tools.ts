/**
 * The agent tool catalog: one definition per tool, shared by the MCP server, the `email-blast` CLI and the
 * in-app AI chat (packages/host). Each tool calls the Worker API through `createClient` from @email-blast/api;
 * the Worker enforces the token's scopes, `scopes` here only decides which tools are offered.
 *
 * Kinds: read = no change; draft = puts mail in the approval queue (POST /outbox), nothing is delivered;
 * write = changes mailbox or list state; send = delivers mail now (only with the 'send' scope).
 */
import type { ApiClient, ComposeInput, Folder, MessageDetail, MessageSummary, Scope } from '@email-blast/api';
import { ApiError, FOLDERS } from '@email-blast/api';
import { mailText } from './mail-text.ts';
import type { JsonSchema, ObjectSchema } from './schema.ts';

export type ToolKind = 'read' | 'draft' | 'write' | 'send';

export interface ToolDef {
  /** MCP / model tool name (snake_case). */
  name: string;
  /** CLI subcommand. */
  command: string;
  /** CLI positional arguments, mapped in order to these input fields (an array field takes the rest). */
  args?: readonly string[];
  description: string;
  input: ObjectSchema;
  /** Every scope the calls need. */
  scopes: readonly Scope[];
  kind: ToolKind;
  run(client: ApiClient, input: Record<string, unknown>): Promise<unknown>;
}

// ── Schema pieces ─────────────────────────────────────────────────────────

const str = (description: string, extra: { maxLength?: number; minLength?: number } = {}): JsonSchema => ({ type: 'string', description, maxLength: 500, ...extra });
const email = (description: string): JsonSchema => ({ type: 'string', format: 'email', description });
const emails = (description: string, max = 50): JsonSchema => ({ type: 'array', items: { type: 'string', format: 'email' }, maxItems: max, description });
const id = (description: string): JsonSchema => ({ type: 'string', minLength: 1, maxLength: 100, description });
const ids = (description: string): JsonSchema => ({ type: 'array', items: { type: 'string', minLength: 1, maxLength: 100 }, minItems: 1, maxItems: 100, description });
const bool = (description: string): JsonSchema => ({ type: 'boolean', description });
const cursor: JsonSchema = { type: 'string', maxLength: 200, description: 'nextCursor from the previous page' };
const limit: JsonSchema = { type: 'integer', minimum: 1, maximum: 50, description: 'Items per page (default 20)' };
const folder: JsonSchema = { type: 'string', enum: FOLDERS, description: 'inbox (default), sent, archive or trash' };
const body: JsonSchema = { type: 'string', minLength: 1, maxLength: 50_000, description: 'Plain text body. Line breaks are kept.' };
const subject: JsonSchema = { type: 'string', maxLength: 300, description: 'Subject line' };

function object(properties: Record<string, JsonSchema>, required: string[] = []): ObjectSchema {
  return { type: 'object', properties, required, additionalProperties: false };
}

// ── Output shaping (compact, for model context) ───────────────────────────

function messageRow(m: MessageSummary) {
  return {
    id: m.id,
    threadId: m.threadId,
    date: m.date,
    folder: m.folder,
    direction: m.direction,
    from: m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address,
    ourAddress: m.ourAddress,
    subject: m.subject,
    preview: m.preview,
    read: m.read,
    replied: m.replied,
    hasAttachments: m.hasAttachments,
    bulk: m.bulk,
    authFailed: [m.auth.spf, m.auth.dkim, m.auth.dmarc].some((v) => v === 'fail'),
  };
}

async function readFull(client: ApiClient, m: MessageDetail, maxChars: number) {
  const parsed = await mailText(await (await client.getRaw(m.id)).arrayBuffer(), maxChars);
  return {
    ...messageRow(m),
    to: m.to,
    cc: m.cc,
    replyTo: parsed.replyTo,
    auth: m.auth,
    attachments: parsed.attachments,
    text: parsed.text,
    truncated: parsed.truncated,
  };
}

function queued(a: { id: string; status: string; from: string; to: string[]; subject: string }) {
  return {
    approvalId: a.id,
    status: a.status,
    from: a.from,
    to: a.to,
    subject: a.subject,
    note: 'Queued for approval. Nothing was sent: a person approves it in Email Blast (app, Telegram or Discord).',
  };
}

function compose(input: Record<string, unknown>): ComposeInput {
  return {
    from: input.from as string,
    to: input.to as string[],
    cc: (input.cc as string[] | undefined) ?? [],
    bcc: (input.bcc as string[] | undefined) ?? [],
    subject: (input.subject as string | undefined) ?? '',
    text: input.text as string,
  };
}

/**
 * POST /outbox with one idempotency key per call: a lost answer is retried once with the same key, and the Worker
 * answers it with the approval the first try made (never a second approval of the same mail).
 */
async function queueOnce(c: ApiClient, input: ComposeInput) {
  const mail = { ...input, idempotencyKey: crypto.randomUUID() };
  try {
    return queued(await c.requestSend(mail));
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== 'network') throw e;
  }
  return queued(await c.requestSend(mail));
}

/**
 * POST /send with one idempotency key per call (SND-B1). When the answer is lost (network error) the call is tried
 * once more with the same key; the Worker never sends a key twice. Its answers to that retry:
 * already_sent → the first try went out (sent: true); send_in_progress → the first try is still being sent (or its
 * request died and its 2-minute lease runs): not confirmed, `sent: 'unconfirmed'`, check Sent before anything else.
 * send_unconfirmed (the carrier did not answer in time; the key stays spent) is also `sent: 'unconfirmed'`, with its
 * own note. idempotency_key_reused (the caller's key named another mail) stays an error: nothing was sent.
 */
async function sendOnce(c: ApiClient, input: ComposeInput, idempotencyKey: string) {
  const mail = { ...input, idempotencyKey };
  const done = (r: Awaited<ReturnType<ApiClient['send']>>) => ({ sent: true, messageId: r.message.id, via: r.via, to: input.to, subject: r.message.subject });
  const NOTES = {
    send_in_progress:
      'Not confirmed: a request with this key is still being sent. Check the Sent folder (list_messages folder=sent) in a minute; retry only with the same idempotencyKey.',
    send_unconfirmed:
      'Not confirmed: the carrier did not answer in time, so the mail may have gone out. Check the Sent folder (list_messages folder=sent) and with the recipient; do not send it again under a new key.',
  } as const;
  const unconfirmed = (e: unknown) =>
    e instanceof ApiError && (e.code === 'send_in_progress' || e.code === 'send_unconfirmed')
      ? { sent: 'unconfirmed' as const, messageId: null, to: input.to, subject: input.subject, idempotencyKey, note: NOTES[e.code] }
      : null;
  try {
    return done(await c.send(mail));
  } catch (e) {
    const u = unconfirmed(e);
    if (u) return u;
    if (!(e instanceof ApiError) || e.code !== 'network') throw e;
  }
  try {
    return done(await c.send(mail));
  } catch (e) {
    const u = unconfirmed(e);
    if (u) return u;
    if (e instanceof ApiError && e.code === 'already_sent') {
      return {
        sent: true, messageId: null, to: input.to, subject: input.subject, idempotencyKey,
        note: 'The first try went out but its answer was lost; it was not sent twice.',
      };
    }
    throw e;
  }
}

/** Reply fields for a received (or sent) message: our receiving address, Reply-To first, "Re:" once. */
async function replyInput(client: ApiClient, input: Record<string, unknown>): Promise<ComposeInput> {
  const original = await client.getMessage(input.messageId as string);
  let to: string[];
  if (original.direction === 'out') to = original.to;
  else {
    const parsed = await mailText(await (await client.getRaw(original.id)).arrayBuffer(), 0);
    to = parsed.replyTo.length ? parsed.replyTo : [original.from.address];
  }
  return {
    from: original.ourAddress,
    to,
    cc: (input.cc as string[] | undefined) ?? [],
    subject: /^re:/i.test(original.subject.trim()) ? original.subject : `Re: ${original.subject}`,
    text: input.text as string,
    replyToId: original.id,
    quote: (input.quote as boolean | undefined) ?? true,
  };
}

// ── Catalog ───────────────────────────────────────────────────────────────

export const TOOLS: readonly ToolDef[] = [
  {
    name: 'mailbox_summary',
    command: 'mailbox',
    description: 'Counts per folder, domain and receiving address (total and unread). Start here to see what is in the mailbox.',
    input: object({}),
    scopes: ['read'],
    kind: 'read',
    run: (c) => c.mailbox(),
  },
  {
    name: 'list_messages',
    command: 'messages',
    description:
      'List messages newest first with filters (folder, receiving address or domain, unread, unreplied, sender, dates, text). Returns ids for read_message and a nextCursor for the next page.',
    input: object({
      folder,
      domain: str('Only mail for this domain of ours, e.g. example.com', { maxLength: 253 }),
      address: email('Only mail received at (or sent from) this address of ours'),
      unread: bool('Only unread'),
      unreplied: bool('Only messages not replied to'),
      attachments: bool('Only messages with attachments'),
      from: str('Sender address or domain contains this text', { maxLength: 320 }),
      since: { type: 'string', format: 'date', description: 'ISO date, inclusive' },
      until: { type: 'string', format: 'date', description: 'ISO date, inclusive' },
      query: str('Text in subject, sender or preview'),
      cursor,
      limit,
    }),
    scopes: ['read'],
    kind: 'read',
    run: async (c, i) => {
      const page = await c.listMessages({
        folder: i.folder as Folder | undefined,
        domain: i.domain as string | undefined,
        address: i.address as string | undefined,
        unread: i.unread as boolean | undefined,
        unreplied: i.unreplied as boolean | undefined,
        attachments: i.attachments as boolean | undefined,
        from: i.from as string | undefined,
        since: i.since as string | undefined,
        until: i.until as string | undefined,
        q: i.query as string | undefined,
        cursor: i.cursor as string | undefined,
        limit: (i.limit as number | undefined) ?? 20,
      });
      return { items: page.items.map(messageRow), nextCursor: page.nextCursor };
    },
  },
  {
    name: 'search_messages',
    command: 'search',
    args: ['query'],
    description: 'Search messages by text in subject, sender or preview, newest first.',
    input: object({ query: str('Words to look for', { minLength: 1 }), folder, cursor, limit }, ['query']),
    scopes: ['read'],
    kind: 'read',
    run: async (c, i) => {
      const page = await c.listMessages({ q: i.query as string, folder: i.folder as Folder | undefined, cursor: i.cursor as string | undefined, limit: (i.limit as number | undefined) ?? 20 });
      return { items: page.items.map(messageRow), nextCursor: page.nextCursor };
    },
  },
  {
    name: 'read_message',
    command: 'read',
    args: ['id'],
    description: 'Read one message: headers, sender authentication, attachment names and the body as plain text.',
    input: object({ id: id('Message id from list_messages') }, ['id']),
    scopes: ['read'],
    kind: 'read',
    run: async (c, i) => readFull(c, await c.getMessage(i.id as string), 20_000),
  },
  {
    name: 'read_thread',
    command: 'thread',
    args: ['threadId'],
    description: 'Read a whole conversation (oldest first, up to the 20 latest messages), each with its plain-text body.',
    input: object({ threadId: id('threadId from list_messages or read_message') }, ['threadId']),
    scopes: ['read'],
    kind: 'read',
    run: async (c, i) => {
      const { items } = await c.getThread(i.threadId as string);
      const recent = items.slice(-20);
      const messages = [];
      for (const m of recent) messages.push(await readFull(c, m, 6_000));
      return { threadId: i.threadId, total: items.length, messages };
    },
  },
  {
    name: 'mark_read',
    command: 'mark-read',
    args: ['ids'],
    description: 'Mark messages read (or unread with read=false).',
    input: object({ ids: ids('Message ids'), read: bool('true = read (default), false = unread') }, ['ids']),
    // Changes what the person sees in the inbox: not for read-only tokens (the Worker requires 'draft' too).
    scopes: ['draft'],
    kind: 'write',
    run: async (c, i) => {
      const read = (i.read as boolean | undefined) ?? true;
      for (const mid of i.ids as string[]) await c.patchMessage(mid, { read });
      return { updated: (i.ids as string[]).length, read };
    },
  },
  {
    name: 'archive_messages',
    command: 'archive',
    args: ['ids'],
    description: 'Move messages to the archive folder.',
    input: object({ ids: ids('Message ids') }, ['ids']),
    // Changes what the person sees in the inbox: not for read-only tokens (the Worker requires 'draft' too).
    scopes: ['draft'],
    kind: 'write',
    run: async (c, i) => {
      for (const mid of i.ids as string[]) await c.patchMessage(mid, { folder: 'archive' });
      return { archived: (i.ids as string[]).length };
    },
  },
  {
    name: 'list_senders',
    command: 'senders',
    description: 'Our addresses that mail can be sent from, and whether sending is set up for each.',
    input: object({}),
    scopes: ['read'],
    kind: 'read',
    run: (c) => c.senders(),
  },
  {
    name: 'draft_reply',
    command: 'draft-reply',
    args: ['messageId'],
    description:
      'Write a reply to a message and queue it for a person to approve. Sent from the address the original was received at, in the same conversation, quoting the original. Nothing is sent until approved.',
    input: object(
      {
        messageId: id('The message being answered'),
        text: body,
        cc: emails('Extra Cc addresses'),
        quote: bool('Quote the original below the reply (default true)'),
      },
      ['messageId', 'text'],
    ),
    scopes: ['read', 'draft'],
    kind: 'draft',
    run: async (c, i) => queueOnce(c, await replyInput(c, i)),
  },
  {
    name: 'draft_mail',
    command: 'draft',
    description: 'Write a new message and queue it for a person to approve. Use list_senders for the from address. Nothing is sent until approved.',
    input: object(
      { from: email('One of our sending addresses'), to: { ...emails('Recipients'), minItems: 1 } as JsonSchema, cc: emails('Cc'), bcc: emails('Bcc'), subject, text: body },
      ['from', 'to', 'subject', 'text'],
    ),
    scopes: ['draft'],
    kind: 'draft',
    run: (c, i) => queueOnce(c, compose(i)),
  },
  {
    name: 'send_mail',
    command: 'send',
    description:
      'Send a message now, without approval. Only for tokens with the send scope. Set replyToId to answer a message in its conversation. Prefer draft_mail / draft_reply unless the person asked to send directly.',
    input: object(
      {
        from: email('One of our sending addresses'),
        to: { ...emails('Recipients'), minItems: 1 } as JsonSchema,
        cc: emails('Cc'),
        bcc: emails('Bcc'),
        subject,
        text: body,
        replyToId: id('Message being answered (sets In-Reply-To and marks it replied)'),
        idempotencyKey: {
          type: 'string',
          minLength: 8,
          maxLength: 128,
          description:
            'Optional key for this one mail (A–Z a–z 0–9 . _ : -). Made for you when absent. Pass the same key only to retry the same mail after a lost answer: the server sends each key once.',
        },
      },
      ['from', 'to', 'subject', 'text'],
    ),
    scopes: ['send'],
    kind: 'send',
    run: (c, i) => sendOnce(c, { ...compose(i), replyToId: (i.replyToId as string | undefined) ?? null }, (i.idempotencyKey as string | undefined) ?? crypto.randomUUID()),
  },
  {
    name: 'list_templates',
    command: 'templates',
    description: 'Saved emails (templates) for bulk sends: id, name, kind, subject, how often used.',
    input: object({}),
    scopes: ['read'],
    kind: 'read',
    run: (c) => c.templates(),
  },
  {
    name: 'list_lists',
    command: 'lists',
    description: 'Recipient lists with member counts.',
    input: object({}),
    scopes: ['read'],
    kind: 'read',
    run: (c) => c.lists(),
  },
  {
    name: 'add_list_members',
    command: 'add-members',
    args: ['listId'],
    description: 'Add people to a list, or update the name of people already in it. Suppressed (unsubscribed, bounced) addresses still get no mail.',
    input: object(
      {
        listId: id('List id from list_lists'),
        members: {
          type: 'array',
          minItems: 1,
          maxItems: 500,
          items: object({ email: email('Address'), name: str('Name', { maxLength: 200 }) }, ['email']),
          description: 'People to add',
        },
      },
      ['listId', 'members'],
    ),
    scopes: ['lists'],
    kind: 'write',
    run: (c, i) => c.upsertMembers(i.listId as string, { mode: 'add', members: i.members as { email: string; name?: string }[] }),
  },
  {
    name: 'list_sends',
    command: 'sends',
    description: 'Bulk sends newest first with status and counts (sent, failed, skipped, opened, bounced, replied).',
    input: object({ status: { type: 'string', enum: ['draft', 'scheduled', 'sending', 'paused', 'done', 'stopped', 'failed'], description: 'Only this status' }, cursor }),
    scopes: ['read'],
    kind: 'read',
    run: (c, i) => c.sends({ status: i.status as string | undefined, cursor: i.cursor as string | undefined }),
  },
  {
    name: 'send_status',
    command: 'send-status',
    args: ['id'],
    description: 'Status and counts of one bulk send.',
    input: object({ id: id('Send id from list_sends') }, ['id']),
    scopes: ['read'],
    kind: 'read',
    run: async (c, i) => {
      const { html: _html, text: _text, ...rest } = await c.getSend(i.id as string);
      return rest;
    },
  },
  {
    name: 'get_limits',
    command: 'limits',
    description: 'Sending limits used today and this month, the daily cap, and bounce/complaint rates.',
    input: object({}),
    scopes: ['read'],
    kind: 'read',
    run: (c) => c.limits(),
  },
  {
    name: 'list_notifications',
    command: 'notifications',
    description: 'Notifications newest first (new mail, briefings, alerts, sends, approvals).',
    input: object({ unread: bool('Only unread'), cursor }),
    scopes: ['read'],
    kind: 'read',
    run: (c, i) => c.notifications({ unread: i.unread as boolean | undefined, cursor: i.cursor as string | undefined }),
  },
  {
    name: 'list_approvals',
    command: 'approvals',
    description: 'Mail waiting for approval (replies and agent drafts). status=all includes decided ones.',
    input: object({ status: { type: 'string', enum: ['pending', 'all'], description: 'pending (default) or all' } }),
    scopes: ['read'],
    kind: 'read',
    run: (c, i) => c.approvals((i.status as 'pending' | 'all' | undefined) ?? 'pending'),
  },
];

/** Tools a token (or a chat) with these scopes may use. 'admin' implies every scope, as in the Worker. */
export function toolsFor(scopes: readonly Scope[]): ToolDef[] {
  const all = scopes.includes('admin');
  return TOOLS.filter((t) => all || t.scopes.every((s) => scopes.includes(s)));
}
