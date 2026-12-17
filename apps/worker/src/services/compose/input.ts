/** Boundary checks for one-to-one mail, drafts and signatures. Everything the routes accept passes through here. */
import type { OutgoingAttachment, SignatureInput } from '@email-blast/api';
import { COMPOSE_LIMITS } from '@email-blast/api';
import { base64Size, isBase64 } from '@email-blast/core/base64';
import { invalid, isEmail } from '../../lib/http';

/** A ComposeInput after shape checks: every field present, addresses lowercased. */
export interface ComposeFields {
  from: string;
  fromName: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string | null;
  replyToId: string | null;
  replyAll: boolean;
  quote: boolean;
  quotedText: string | null;
  forwardOfId: string | null;
  /** undefined: the default signature of `from`; null: none. */
  signatureId: string | null | undefined;
  attachments: OutgoingAttachment[];
  draftId: string | null;
  /** POST /send: the client's key for this mail (required without draftId; services/compose/sendKeys.ts). */
  idempotencyKey: string | null;
}

/** Draft fields a screen or agent may write (autosave: only the given ones change). */
export interface DraftPatch {
  from?: string | null;
  fromName?: string | null;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text?: string;
  html?: string | null;
  replyToId?: string | null;
  forwardOfId?: string | null;
  quote?: boolean;
  quotedText?: string | null;
  signatureId?: string | null;
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SEND_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const show = (v: unknown) => JSON.stringify(v).slice(0, 80);
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim();

function record(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Body must be a JSON object');
  return body as Record<string, unknown>;
}

function optId(v: unknown, name: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !ID_RE.test(v)) throw invalid(`${name} must be an id`);
  return v;
}

function text(v: unknown, name: string, max: number): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw invalid(`${name} must be a string`);
  if (v.length > max) throw invalid(`${name} is longer than ${max} characters`);
  return v;
}

function optText(v: unknown, name: string, max: number): string | null {
  if (v === undefined || v === null) return null;
  return text(v, name, max);
}

function optName(v: unknown, name: string): string | null {
  const s = oneLine(text(v, name, 200)).slice(0, 100);
  return s || null;
}

function bool(v: unknown, name: string): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v !== 'boolean') throw invalid(`${name} must be true or false`);
  return v;
}

function addresses(v: unknown, name: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw invalid(`${name} must be an array of addresses`);
  if (v.length > COMPOSE_LIMITS.recipients) throw invalid(`${name} has more than ${COMPOSE_LIMITS.recipients} addresses`);
  return v.map((a) => {
    const s = typeof a === 'string' ? a.trim().toLowerCase() : '';
    if (!isEmail(s)) throw invalid(`${name}: ${show(a)} is not an email address`);
    return s;
  });
}

function attachments(v: unknown): OutgoingAttachment[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw invalid('attachments must be an array');
  if (v.length > COMPOSE_LIMITS.attachments) throw invalid(`More than ${COMPOSE_LIMITS.attachments} attachments`);
  const list = v.map((a, i) => {
    const o = record(a);
    const filename = typeof o.filename === 'string' ? oneLine(o.filename) : '';
    if (!filename || filename.length > 255) throw invalid(`attachments[${i}].filename must be 1–255 characters`);
    const contentType = typeof o.contentType === 'string' ? o.contentType.trim().toLowerCase() : '';
    if (!CONTENT_TYPE_RE.test(contentType)) throw invalid(`attachments[${i}].contentType must be a media type`);
    if (typeof o.content !== 'string' || !isBase64(o.content)) throw invalid(`attachments[${i}].content must be base64`);
    return { filename, contentType, content: o.content };
  });
  assertAttachmentBytes(list.reduce((n, a) => n + base64Size(a.content), 0));
  return list;
}

export function assertAttachmentBytes(total: number): void {
  if (total > COMPOSE_LIMITS.attachmentBytes) {
    throw invalid(`Attachments total ${total} bytes; the limit is ${COMPOSE_LIMITS.attachmentBytes}`);
  }
}

/** POST /send and /outbox body. Reply defaults (from, to, subject) are filled later, against the original. */
export function parseCompose(body: unknown): ComposeFields {
  const o = record(body);
  const from = text(o.from, 'from', 320).trim().toLowerCase();
  if (from && !isEmail(from)) throw invalid('from must be an email address');
  const replyToId = optId(o.replyToId, 'replyToId');
  const forwardOfId = optId(o.forwardOfId, 'forwardOfId');
  if (replyToId && forwardOfId) throw invalid('A mail is either a reply or a forward');
  return {
    from,
    fromName: optName(o.fromName, 'fromName'),
    to: addresses(o.to, 'to'),
    cc: addresses(o.cc, 'cc'),
    bcc: addresses(o.bcc, 'bcc'),
    subject: oneLine(text(o.subject, 'subject', COMPOSE_LIMITS.subject)),
    text: text(o.text, 'text', COMPOSE_LIMITS.text),
    html: optText(o.html, 'html', COMPOSE_LIMITS.html),
    replyToId,
    replyAll: bool(o.replyAll, 'replyAll'),
    quote: bool(o.quote, 'quote'),
    quotedText: optText(o.quotedText, 'quotedText', COMPOSE_LIMITS.text),
    forwardOfId,
    signatureId: o.signatureId === undefined ? undefined : optId(o.signatureId, 'signatureId'),
    attachments: attachments(o.attachments),
    draftId: optId(o.draftId, 'draftId'),
    idempotencyKey: sendKey(o.idempotencyKey),
  };
}

function sendKey(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !SEND_KEY_RE.test(v)) throw invalid('idempotencyKey must be 8–128 of A–Z a–z 0–9 . _ : -');
  return v;
}

/** Recipients as typed (autosave keeps half-written ones; they are checked when sent). */
function typedAddresses(v: unknown, name: string): string[] {
  if (!Array.isArray(v)) throw invalid(`${name} must be an array`);
  if (v.length > 100) throw invalid(`${name} has more than 100 entries`);
  return v
    .map((a, i) => {
      if (typeof a !== 'string') throw invalid(`${name}[${i}] must be a string`);
      return a.trim().slice(0, 320);
    })
    .filter(Boolean);
}

export function parseDraftInput(body: unknown): DraftPatch {
  const o = record(body);
  const p: DraftPatch = {};
  if ('from' in o) p.from = o.from === null || o.from === '' ? null : text(o.from, 'from', 320).trim();
  if ('fromName' in o) p.fromName = optName(o.fromName, 'fromName');
  if ('to' in o) p.to = typedAddresses(o.to, 'to');
  if ('cc' in o) p.cc = typedAddresses(o.cc, 'cc');
  if ('bcc' in o) p.bcc = typedAddresses(o.bcc, 'bcc');
  if ('subject' in o) p.subject = oneLine(text(o.subject, 'subject', COMPOSE_LIMITS.subject));
  if ('text' in o) p.text = text(o.text, 'text', COMPOSE_LIMITS.text);
  if ('html' in o) p.html = optText(o.html, 'html', COMPOSE_LIMITS.html);
  if ('replyToId' in o) p.replyToId = optId(o.replyToId, 'replyToId');
  if ('forwardOfId' in o) p.forwardOfId = optId(o.forwardOfId, 'forwardOfId');
  if ('quote' in o) p.quote = bool(o.quote, 'quote');
  if ('quotedText' in o) p.quotedText = optText(o.quotedText, 'quotedText', COMPOSE_LIMITS.text);
  if ('signatureId' in o) p.signatureId = optId(o.signatureId, 'signatureId');
  return p;
}

export function parseSignatureInput(body: unknown): SignatureInput {
  const o = record(body);
  const name = oneLine(text(o.name, 'name', 200));
  if (!name || name.length > 100) throw invalid('name must be 1–100 characters');
  let logoUrl: string | null = null;
  if (o.logoUrl !== undefined && o.logoUrl !== null && o.logoUrl !== '') {
    const raw = text(o.logoUrl, 'logoUrl', 2048).trim();
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw invalid('logoUrl must be an http(s) URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw invalid('logoUrl must be an http(s) URL');
    logoUrl = url.toString();
  }
  return {
    name,
    text: text(o.text, 'text', 10_000),
    logoUrl,
    defaultFor: [...new Set(addresses(o.defaultFor, 'defaultFor'))],
  };
}
