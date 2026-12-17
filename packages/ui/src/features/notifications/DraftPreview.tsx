import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import type { ApprovalForward, ApprovalOriginal, ApprovalQuoted } from '@email-blast/api';
import { cx } from '../../components/ui';
import { fileSize, readerTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { paths } from '../../lib/routes';
import { MailFrame, RemoteImagesNote } from '../mail/MailFrame';
import { frameDocument, hasRemoteImages } from '../mail/parse';

/** Everything a mail waiting for approval sends (approvals, drafts waiting for approval, approval cards in AI chat). */
export interface DraftMail {
  from: string;
  fromName?: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  /** The HTML body that goes out (most mail apps show it instead of the text). */
  html?: string | null;
  attachments?: { filename: string; contentType: string; size: number }[];
  forwardOf?: ApprovalForward | null;
  /** The received message this mail answers. */
  original?: ApprovalOriginal | null;
  /** The quote or forwarded text that goes out below the body (written by the draft's author: shown in full). */
  quoted?: ApprovalQuoted | null;
}

const REPLY_SUBJECT = /^\s*(re|aw|sv|답장|회신)\s*:/i;

/** A reply-looking subject with no received message linked: it goes out as a new mail, not in a conversation. */
export function replyWithoutOriginal(mail: Pick<DraftMail, 'subject' | 'original'>): boolean {
  return !mail.original && REPLY_SUBJECT.test(mail.subject);
}

/** Sent from another of our addresses than the one the original came to (the person may not expect it). */
export function otherAddress(mail: Pick<DraftMail, 'from' | 'original'>): string | null {
  const at = mail.original?.receivedAt;
  return at && mail.from && at.toLowerCase() !== mail.from.toLowerCase() ? at : null;
}

const who = (address: string, name: string | null | undefined) => (name ? `${name} <${address}>` : address);

/**
 * A mail as it will go out: sender with name, every recipient (Bcc included), subject, files, the forwarded
 * original, the original being answered (its stored preview, for context), the body (HTML in the reader's sandboxed
 * frame with remote images blocked, else the text), and below it the quote or forwarded text in full, as sent.
 * `body` replaces the body while the text is being edited.
 */
export function DraftPreview({ mail, body, className }: { mail: DraftMail; body?: ReactNode; className?: string }) {
  const { t, lang } = useT();
  const rows: [string, ReactNode][] = [
    [t('notifications.approval.from'), who(mail.from, mail.fromName)],
    [t('notifications.approval.to'), mail.to.join(', ')],
  ];
  if (mail.cc?.length) rows.push([t('notifications.approval.cc'), mail.cc.join(', ')]);
  if (mail.bcc?.length) {
    rows.push([
      t('notifications.approval.bcc'),
      <span className="font-medium text-status-warning">{t('notifications.approval.bccValue', { n: mail.bcc.length, addresses: mail.bcc.join(', ') })}</span>,
    ]);
  }
  rows.push([t('notifications.approval.subject'), mail.subject || '—']);
  // The forwarded original goes out as an .eml attachment; it has its own row below, so it is not listed twice.
  const files = (mail.attachments ?? []).filter((f) => !(mail.forwardOf && f.contentType === 'message/rfc822'));
  if (files.length) {
    rows.push([t('notifications.approval.attachments'), files.map((f) => `${f.filename} · ${fileSize(f.size, lang)}`).join(', ')]);
  }
  if (mail.forwardOf) {
    rows.push([
      t('notifications.approval.forward'),
      mail.forwardOf.size !== undefined
        ? t('notifications.approval.forwardValueSize', { subject: mail.forwardOf.subject || t('compose.noSubject'), from: who(mail.forwardOf.from, mail.forwardOf.fromName), size: fileSize(mail.forwardOf.size, lang) })
        : t('notifications.approval.forwardValue', { subject: mail.forwardOf.subject || t('compose.noSubject'), from: who(mail.forwardOf.from, mail.forwardOf.fromName) }),
    ]);
  }
  const other = otherAddress(mail);
  const noOriginal = replyWithoutOriginal(mail);

  return (
    <div className={cx('flex flex-col gap-inline', className)}>
      <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-control gap-y-hair text-body-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-muted">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {other || noOriginal ? (
        <ul className="flex flex-col gap-hair">
          {other ? <Warning>{t('notifications.approval.otherAddress', { address: other })}</Warning> : null}
          {noOriginal ? <Warning>{t('notifications.approval.noOriginal')}</Warning> : null}
        </ul>
      ) : null}
      {mail.original ? <Original original={mail.original} /> : null}
      {body ?? (mail.html ? <HtmlBody html={mail.html} text={mail.text} /> : <TextBody text={mail.text} />)}
      {mail.quoted ? <Quoted quoted={mail.quoted} /> : null}
    </div>
  );
}

/** What goes out below the body, whole: a reply's quote, or the text under '전달된 메일' of a forward. */
function Quoted({ quoted }: { quoted: ApprovalQuoted }) {
  const { t } = useT();
  const label = t(quoted.kind === 'forward' ? 'notifications.approval.forwardText' : 'notifications.approval.quoted');
  return (
    <section aria-label={label} className="flex flex-col gap-tight text-body-sm">
      <span className="text-caption font-medium text-text-primary">{label}</span>
      <div className="max-h-[240px] overflow-y-auto rounded-control border border-border-default bg-bg-subtle px-control py-inline break-words whitespace-pre-wrap">
        {quoted.text || '—'}
      </div>
    </section>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-start gap-tight text-body-sm text-status-warning">
      <AlertTriangle size={14} strokeWidth={1.75} className="mt-[3px] shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </li>
  );
}

function TextBody({ text }: { text: string }) {
  const { t } = useT();
  return (
    <div
      aria-label={t('notifications.approval.body')}
      className="max-h-[240px] overflow-y-auto rounded-control border border-border-default bg-bg-subtle px-control py-inline text-body-sm break-words whitespace-pre-wrap"
    >
      {text || '—'}
    </div>
  );
}

/** The HTML as recipients see it (scripts never run, remote images on request), and the text part folded below. */
function HtmlBody({ html, text }: { html: string; text: string }) {
  const { t } = useT();
  const [allowRemote, setAllowRemote] = useState(false);
  const doc = useMemo(() => frameDocument({ html, text: null }, { allowRemote }), [html, allowRemote]);
  return (
    <div className="flex flex-col gap-tight">
      <div className="flex items-center gap-inline text-caption text-text-muted">
        <span className="font-medium text-text-primary">{t('notifications.approval.html')}</span>
        {!allowRemote && hasRemoteImages(html) ? (
          <>
            <span>·</span>
            <RemoteImagesNote onShow={() => setAllowRemote(true)} />
          </>
        ) : null}
      </div>
      <div aria-label={t('notifications.approval.body')} className="max-h-[360px] overflow-y-auto rounded-control border border-border-default bg-bg-default px-control py-inline">
        <MailFrame doc={doc} title={t('notifications.approval.body')} />
      </div>
      <details className="group text-body-sm">
        <summary className="flex cursor-pointer list-none items-center gap-tight text-label text-text-muted select-none hover:text-text-primary">
          <ChevronRight size={14} strokeWidth={1.75} className="transition-transform group-open:rotate-90" aria-hidden />
          {t('notifications.approval.textVersion')}
        </summary>
        <div className="mt-tight max-h-[200px] overflow-y-auto rounded-control border border-border-default bg-bg-subtle px-control py-inline break-words whitespace-pre-wrap">
          {text || '—'}
        </div>
      </details>
    </div>
  );
}

const PREVIEW_LINES = 3;

/** The received message being answered: who sent it, to which of our addresses, and its first lines. */
function Original({ original: o }: { original: ApprovalOriginal }) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  const lines = o.excerpt.replace(/\r\n?/g, '\n').trim().split('\n');
  const more = lines.length > PREVIEW_LINES;
  const shown = open ? lines : lines.slice(0, PREVIEW_LINES);
  return (
    <section aria-label={t('notifications.approval.original')} className="flex flex-col gap-tight rounded-control border border-border-default px-control py-inline text-body-sm">
      <header className="flex flex-wrap items-baseline gap-x-inline gap-y-hair">
        <span className="font-medium">{t('notifications.approval.original')}</span>
        <span className="min-w-0 flex-1 truncate text-text-muted" title={`${who(o.from, o.fromName)} → ${o.receivedAt}`}>
          {t('notifications.approval.originalFrom', { from: who(o.from, o.fromName), address: o.receivedAt })}
        </span>
        <span className="shrink-0 text-caption text-text-muted">{readerTime(o.date, lang)}</span>
      </header>
      {o.subject ? <p className="truncate font-medium" title={o.subject}>{o.subject}</p> : null}
      {shown.some((l) => l.trim()) ? <p className="break-words whitespace-pre-wrap text-text-muted">{shown.join('\n')}</p> : null}
      <div className="flex items-center gap-control">
        {more ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            className="flex items-center gap-tight rounded-control text-label font-medium text-accent-default hover:underline"
          >
            {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
            {open ? t('notifications.approval.originalLess') : t('notifications.approval.originalMore')}
          </button>
        ) : null}
        <Link to={paths.mail('inbox', o.messageId)} className="text-label font-medium text-accent-default hover:underline">
          {t('notifications.approval.openMessage')}
        </Link>
      </div>
    </section>
  );
}
