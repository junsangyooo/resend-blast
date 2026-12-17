import { describe, expect, it } from 'vitest';
import { ApiError, COMPOSE_LIMITS } from '@email-blast/api';
import type { Draft, MessageDetail, SenderOption, Signature } from '@email-blast/api';
import { errorKey } from '../../lib/errors';
import { DICT } from '../../lib/i18n/dict';
import {
  EMPTY,
  alreadySent,
  addAddresses,
  checkCompose,
  fromDraft,
  isAddress,
  isBlank,
  newSendKey,
  replyMail,
  resolveSignature,
  sendInProgress,
  sendUnconfirmed,
  sentFirstVersion,
  splitAddresses,
  toComposeInput,
  toDraftInput,
  type ComposeState,
} from './model';

const senders: SenderOption[] = [
  { address: 'hello@example.com', name: 'Example', domain: 'example.com', canSend: true },
  { address: 'off@example.org', name: null, domain: 'example.org', canSend: false },
];

const sig = (id: string, defaultFor: string[] = []): Signature => ({ id, name: id, text: `${id} text`, logoUrl: null, defaultFor, createdAt: '', updatedAt: '' });

const file = (name: string, size: number) => ({ id: name, file: new File([new Uint8Array(size)], name) });

const message = (over: Partial<MessageDetail> = {}): MessageDetail => ({
  id: 'm1',
  threadId: 't1',
  direction: 'in',
  folder: 'inbox',
  from: { address: 'kim@example.net', name: 'Kim' },
  ourAddress: 'help@example.com',
  ourDomain: 'example.com',
  ourLocalPart: 'help',
  counterparty: 'kim@example.net',
  subject: 'Question',
  preview: null,
  date: '2026-12-01T00:00:00Z',
  hasAttachments: false,
  read: true,
  replied: false,
  auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
  bulk: false,
  sendId: null,
  labelIds: [],
  hasAiDraft: false,
  messageId: '<m1@example.net>',
  inReplyTo: null,
  references: [],
  to: ['help@example.com', 'lee@example.org'],
  cc: ['park@example.org', 'sales@example.com'],
  size: 2048,
  headerDate: null,
  ...over,
});

const ours = (a: string) => a.endsWith('@example.com');

const ready: ComposeState = { ...EMPTY, from: 'hello@example.com', to: ['kim@example.net'], subject: 'Hi', text: 'Body' };

describe('recipients', () => {
  it('splits pasted text on commas, semicolons and spaces, keeping the address of Name <address>', () => {
    expect(splitAddresses('a@example.com, B@Example.com;c@example.com\nd@example.com')).toEqual(['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']);
    expect(splitAddresses('Kim Lee <kim@example.net>, lee@example.org')).toEqual(['kim@example.net', 'lee@example.org']);
    expect(splitAddresses('   ')).toEqual([]);
  });
  it('adds without duplicates', () => {
    expect(addAddresses(['a@example.com'], ['a@example.com', 'b@example.com', 'b@example.com'])).toEqual(['a@example.com', 'b@example.com']);
  });
  it('accepts only plain addresses', () => {
    expect(isAddress('kim@example.net')).toBe(true);
    expect(isAddress('kim@example')).toBe(false);
    expect(isAddress('kim')).toBe(false);
    expect(isAddress('ki m@example.net')).toBe(false);
  });
});

describe('checkCompose', () => {
  it('passes a complete mail', () => {
    expect(checkCompose(ready, senders, null).problems).toEqual([]);
  });
  it('needs a sender that can send, a recipient and a subject', () => {
    expect(checkCompose({ ...EMPTY }, senders, null).problems).toEqual(['from_missing', 'to_missing', 'subject_missing']);
    expect(checkCompose({ ...ready, from: 'off@example.org' }, senders, null).problems).toEqual(['from_cannot_send']);
  });
  it('lets a reply or forward go without a typed subject', () => {
    expect(checkCompose({ ...ready, subject: '', replyToId: 'm1' }, senders, null).problems).toEqual([]);
    expect(checkCompose({ ...ready, subject: '', forwardOfId: 'm1' }, senders, null).problems).toEqual([]);
  });
  it('names invalid addresses per field', () => {
    const c = checkCompose({ ...ready, cc: ['bad'], bcc: ['also bad@example.org'] }, senders, null);
    expect(c.problems).toEqual(['address_invalid']);
    expect(c.invalid).toEqual({ to: [], cc: ['bad'], bcc: ['also bad@example.org'] });
  });
  it('counts unique recipients across To, Cc and Bcc against the limit', () => {
    const many = Array.from({ length: COMPOSE_LIMITS.recipients }, (_, i) => `r${i}@example.org`);
    expect(checkCompose({ ...ready, to: many, cc: [many[0]!] }, senders, null).problems).toEqual([]);
    const c = checkCompose({ ...ready, to: many, cc: ['one-more@example.org'] }, senders, null);
    expect(c.recipients).toBe(COMPOSE_LIMITS.recipients + 1);
    expect(c.problems).toEqual(['too_many_recipients']);
  });
  it('counts the forwarded original against the attachment limits', () => {
    const half = COMPOSE_LIMITS.attachmentBytes / 2;
    expect(checkCompose({ ...ready, files: [file('a.pdf', half)] }, senders, { size: half }).problems).toEqual([]);
    const over = checkCompose({ ...ready, files: [file('a.pdf', half)] }, senders, { size: half + 1 });
    expect(over.problems).toEqual(['files_too_large']);
    expect(over.files).toEqual({ count: 2, bytes: COMPOSE_LIMITS.attachmentBytes + 1 });
  });
  it('limits the number of files', () => {
    const files = Array.from({ length: COMPOSE_LIMITS.attachments + 1 }, (_, i) => file(`f${i}.txt`, 1));
    expect(checkCompose({ ...ready, files }, senders, null).problems).toEqual(['too_many_files']);
  });
  it('limits subject and text length', () => {
    expect(checkCompose({ ...ready, subject: 'x'.repeat(COMPOSE_LIMITS.subject + 1) }, senders, null).problems).toEqual(['subject_too_long']);
    expect(checkCompose({ ...ready, text: 'x'.repeat(COMPOSE_LIMITS.text + 1) }, senders, null).problems).toEqual(['text_too_long']);
  });
  it('knows a blank mail', () => {
    expect(isBlank({ ...EMPTY, from: 'hello@example.com' })).toBe(true);
    expect(isBlank({ ...EMPTY, text: ' x ' })).toBe(false);
  });
});

describe('alreadySent', () => {
  it('a repeated send of a sent draft counts as sent; other conflicts do not', () => {
    expect(alreadySent(new ApiError('conflict', 'This draft was already sent', 409))).toBe(true);
    // Being sent is not sent: the carrier may still refuse it (sendInProgress).
    expect(alreadySent(new ApiError('conflict', 'This draft is already being sent', 409))).toBe(false);
    expect(alreadySent(new ApiError('conflict', 'This draft waits for approval: decide the approval instead', 409))).toBe(false);
    expect(alreadySent(new ApiError('network', 'already sent', null))).toBe(false);
  });
  it('a repeat of this window\'s idempotency key counts as sent only once the carrier took it (SND-B1)', () => {
    expect(alreadySent(new ApiError('already_sent', 'A mail with this idempotencyKey was already sent', 409))).toBe(true);
    // Still being sent (it may yet be refused): neither sent nor a failure; the window stays open.
    const pending = new ApiError('send_in_progress', 'A mail with this idempotencyKey is being sent: check Sent in a moment', 409);
    expect(alreadySent(pending)).toBe(false);
    expect(sendInProgress(pending)).toBe(true);
    expect(sendInProgress(new ApiError('conflict', 'This draft was already sent or is being sent', 409))).toBe(true);
    expect(sendInProgress(new ApiError('already_sent', 'A mail with this idempotencyKey was already sent', 409))).toBe(false);
  });

  it('no answer from the carrier in time is neither sent (no toast) nor a failure to retry', () => {
    const late = new ApiError('send_unconfirmed', 'The carrier did not answer in time', 504);
    expect(sendUnconfirmed(late)).toBe(true);
    expect(alreadySent(late)).toBe(false);
    expect(sendInProgress(late)).toBe(false);
    expect(sendUnconfirmed(new ApiError('upstream', 'did not answer in time', 502))).toBe(false);
  });
});

describe('an earlier version of this window went out (already_sent, detail.edited)', () => {
  it('is not sent (no toast, the window stays) and has its own line in both languages', () => {
    const edited = new ApiError('already_sent', 'already sent; this edited version was not', 409, null, { edited: true });
    expect(alreadySent(edited)).toBe(false);
    expect(sentFirstVersion(edited)).toBe(true);
    const same = new ApiError('already_sent', 'already sent', 409);
    expect(alreadySent(same)).toBe(true);
    expect(sentFirstVersion(same)).toBe(false);
    expect(DICT.ko['compose.firstVersionSent']).toBe('첫 메일 발송됨 · 고친 내용 미발송');
    expect(DICT.en['compose.firstVersionSent']).toBe('First version sent · Your edits were not sent');
  });
});

describe('send errors in words (idempotency key)', () => {
  it('unconfirmed and a reused key have their own lines in both languages', () => {
    const { ko, en } = DICT;
    expect(errorKey(new ApiError('send_unconfirmed', 'x', 504))).toBe('common.error.sendUnconfirmed');
    expect(errorKey(new ApiError('idempotency_key_reused', 'x', 409))).toBe('common.error.keyReused');
    expect(ko['common.error.sendUnconfirmed']).toBe('발송 결과 미확인 · 보낸메일함·받는 사람 확인');
    expect(ko['common.error.keyReused']).toBe('같은 발송 키 재사용 · 새로 작성');
    expect(en['common.error.sendUnconfirmed']).toBeTruthy();
    expect(en['common.error.keyReused']).toBeTruthy();
  });
});

describe('send idempotency key (SND-B1)', () => {
  it('goes with the send; a new key per compose window', () => {
    const key = newSendKey();
    expect(key).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(newSendKey()).not.toBe(key);
    expect(toComposeInput({ ...EMPTY, from: 'hello@example.com', to: ['kim@example.net'] }, [], key).idempotencyKey).toBe(key);
  });
});

describe('reply and forward', () => {
  it('replies to the sender, from the address the mail came to, with Re: and the quote', () => {
    const s = replyMail(message(), 'reply', 'original text', ours);
    expect(s).toMatchObject({ from: 'help@example.com', to: ['kim@example.net'], cc: [], subject: 'Re: Question', replyToId: 'm1', quote: true, quotedText: 'original text' });
  });
  it('reply all adds the other recipients and Cc, never our own addresses', () => {
    const s = replyMail(message(), 'replyAll', '', ours);
    expect(s.to).toEqual(['kim@example.net', 'lee@example.org']);
    expect(s.cc).toEqual(['park@example.org']);
  });
  it('does not stack Re: and answers our own sent mail to its recipients', () => {
    const sent = message({ direction: 'out', from: { address: 'help@example.com', name: null }, to: ['kim@example.net'], cc: [], subject: 'Re: Question' });
    const s = replyMail(sent, 'reply', '', ours);
    expect(s.subject).toBe('Re: Question');
    expect(s.to).toEqual(['kim@example.net']);
  });
  it('replies to the Reply-To addresses when the original has them', () => {
    const s = replyMail(message(), 'reply', '', ours, ['Support@Kim.example']);
    expect(s.to).toEqual(['support@kim.example']);
    const all = replyMail(message(), 'replyAll', '', ours, ['support@kim.example']);
    expect(all.to).toEqual(['support@kim.example', 'lee@example.org']);
    expect(all.cc).toEqual(['park@example.org']);
  });
  it('answers mail from another of our domains to its sender, leaving out only the address we answer from', () => {
    const fromUs = message({ from: { address: 'billing@example.com', name: null }, to: ['help@example.com'], cc: [] });
    expect(replyMail(fromUs, 'reply', '', ours).to).toEqual(['billing@example.com']);
    const all = replyMail({ ...fromUs, to: ['help@example.com', 'lee@example.org'], cc: ['sales@example.com'] }, 'replyAll', '', ours);
    expect(all.to).toEqual(['billing@example.com', 'lee@example.org']);
    expect(all.cc).toEqual([]);
  });
  it('forwards with Fwd:, no recipients, the original attached by id', () => {
    const s = replyMail(message(), 'forward', 'text', ours);
    expect(s).toMatchObject({ to: [], subject: 'Fwd: Question', forwardOfId: 'm1', replyToId: null, quote: false });
  });
});

describe('signatures', () => {
  const list = [sig('team', ['hello@example.com']), sig('plain')];
  it('auto picks the default of the sender, or none', () => {
    expect(resolveSignature({ kind: 'auto' }, 'HELLO@example.com', list)?.id).toBe('team');
    expect(resolveSignature({ kind: 'auto' }, 'other@example.com', list)).toBeNull();
    expect(resolveSignature({ kind: 'none' }, 'hello@example.com', list)).toBeNull();
    expect(resolveSignature({ kind: 'id', id: 'plain' }, 'hello@example.com', list)?.id).toBe('plain');
  });
  it('sends auto as "absent" and none as null', () => {
    expect('signatureId' in toComposeInput(ready, [])).toBe(false);
    expect(toComposeInput({ ...ready, signature: { kind: 'none' } }, []).signatureId).toBeNull();
    expect(toComposeInput({ ...ready, signature: { kind: 'id', id: 'plain' } }, []).signatureId).toBe('plain');
  });
  it('stores what auto resolves to in a draft, and reads it back as that pick', () => {
    const input = toDraftInput(ready, list);
    expect(input.signatureId).toBe('team');
    const d = { ...input, id: 'd1', status: 'draft', fromName: null, html: null, files: [], author: { kind: 'user', name: null }, createdAt: '', updatedAt: '' } as unknown as Draft;
    expect(fromDraft(d).signature).toEqual({ kind: 'id', id: 'team' });
    expect(fromDraft({ ...d, signatureId: null }).signature).toEqual({ kind: 'none' });
  });
  it('drops the quote text when the quote is off', () => {
    expect(toComposeInput({ ...ready, replyToId: 'm1', quote: false, quotedText: 'x' }, []).quotedText).toBeNull();
    expect(toComposeInput({ ...ready, replyToId: 'm1', quote: true, quotedText: 'x' }, []).quotedText).toBe('x');
  });
});
