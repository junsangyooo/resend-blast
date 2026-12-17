import { useEffect, useMemo, useRef, useState } from 'react';
import type { Folder, MessageSummary } from '@email-blast/api';
import { Archive, ArchiveRestore, ArrowRight, FileText, Forward, Mail, Reply, ReplyAll, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { Button, EmptyState, ErrorState, IconButton, Skeleton, useToast } from '../../components/ui';
import { useT, type Key } from '../../lib/i18n';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { fileSize, initial, readerTime } from '../../lib/format';
import { useQuery, type Query } from '../../lib/query';
import { Composer, originalOf, replyMail, type ReplyMode } from '../compose';
import { buildFrameDoc, hasRemoteImages, listedAttachments, parseRaw, quotedText, toParsedUpdate, type ParsedAttachmentView, type ParsedMail } from './parse';
import { authFailed, authPassed, needsHeaderFix } from './headers';
import { markParsed, needsParse } from './backfill';
import { AiReplyPanel } from './AiReplyPanel';
import type { AiAccess } from './ai';
import { LabelChips, LabelPicker } from './labels';
import { MailFrame, RemoteImagesNote } from './MailFrame';
import { useMailbox, useMailMeta } from './mailbox';

interface Props {
  id: string;
  /** The list row, when the message was opened from the list (shows the header before the body loads). */
  hint: MessageSummary | null;
  onChanged: (m: MessageSummary) => void;
  onRemoved: (id: string) => void;
  /** Labels on and off (shared with the list rows). */
  onLabels: (m: MessageSummary, labelIds: string[]) => Promise<void>;
  ai: Query<AiAccess>;
}

const MODE_TITLE: Record<ReplyMode, Key> = { reply: 'compose.reply', replyAll: 'compose.replyAll', forward: 'compose.forward' };
const domainOf = (a: string) => a.slice(a.lastIndexOf('@') + 1).toLowerCase();

/** The composer open under the message: which kind, and the text to start with (AI draft). */
interface Answer {
  mode: ReplyMode;
  text: string;
  /** Changes on each open so a second "답장에 넣기" starts a fresh composer. */
  seq: number;
}

async function loadMessage(id: string) {
  const [detail, raw] = await Promise.all([api.getMessage(id), api.getRaw(id)]);
  const [parsed, thread] = await Promise.all([parseRaw(raw), api.getThread(detail.threadId)]);
  return { detail, parsed, threadCount: thread.items.length };
}

/** Blob URLs for inline (cid:) images and attachment downloads, revoked when the message changes. */
type FileLink = ParsedAttachmentView & { url: string };
const NO_URLS: { cid: Map<string, string>; files: FileLink[] } = { cid: new Map(), files: [] };

function useObjectUrls(parsed: ParsedMail | undefined) {
  const [urls, setUrls] = useState(NO_URLS);
  useEffect(() => {
    if (!parsed) {
      setUrls(NO_URLS);
      return;
    }
    const cid = new Map<string, string>();
    for (const a of parsed.attachments) if (a.contentId) cid.set(a.contentId, URL.createObjectURL(a.blob));
    const files = listedAttachments(parsed).map((f) => ({ ...f, url: URL.createObjectURL(f.blob) }));
    setUrls({ cid, files });
    return () => {
      cid.forEach((u) => URL.revokeObjectURL(u));
      files.forEach((f) => URL.revokeObjectURL(f.url));
    };
  }, [parsed]);
  return urls;
}

export function Reader({ id, hint, onChanged, onRemoved, onLabels, ai }: Props) {
  const { t, lang } = useT();
  const toast = useToast();
  const body = useQuery(() => loadMessage(id), [id]);
  const [allowRemote, setAllowRemote] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const mailbox = useMailbox();
  const { settings } = useMailMeta();
  const parsed = body.data?.parsed;
  const urls = useObjectUrls(parsed);

  // Bring the composer into view when it opens.
  useEffect(() => {
    if (answer) composerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [answer]);

  // First open: write back preview/attachments (the Worker never parses bodies) and mark read. Runs once per
  // loaded message; the callbacks it reads only pass results up.
  useEffect(() => {
    const d = body.data?.detail;
    if (!d) return;
    let alive = true;
    if (needsParse(d)) {
      api.saveParsed(d.id, toParsedUpdate(body.data!.parsed, needsHeaderFix(d))).then(
        (m) => {
          markParsed(d.id);
          if (alive) onChanged(m);
        },
        () => undefined, // the list keeps backfilling; nothing on this screen depends on it
      );
    }
    if (!d.read) {
      api.patchMessage(d.id, { read: true }).then(
        (m) => alive && onChanged(m),
        (e: unknown) => alive && toast({ tone: 'error', message: `${t('mail.reader.updateFailed')} · ${t(errorKey(e))}` }),
      );
    }
    return () => {
      alive = false;
    };
  }, [body.data]);

  const srcDoc = useMemo(() => (parsed ? buildFrameDoc(parsed, { allowRemote, cidUrls: urls.cid }) : ''), [parsed, allowRemote, urls.cid]);

  const m = body.data?.detail ?? hint;
  if (!m) {
    return (
      <section className="flex min-w-0 flex-1 flex-col">
        {body.error ? (
          <ErrorState title={t('mail.reader.bodyError')} error={body.error} onRetry={body.retry} className="flex-1" />
        ) : (
          <div aria-busy="true" className="flex flex-col gap-block p-section">
            <Skeleton className="h-7 w-1/2" />
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
      </section>
    );
  }

  const remote = parsed ? hasRemoteImages(parsed.html) : false;

  const move = async (folder: Folder) => {
    try {
      await api.patchMessage(m.id, { folder });
      onRemoved(m.id);
    } catch (e) {
      toast({ tone: 'error', message: `${t('mail.reader.moveFailed')} · ${t(errorKey(e))}` });
    }
  };
  const restore = async () => {
    try {
      await api.restoreMessage(m.id);
      onRemoved(m.id);
    } catch (e) {
      toast({ tone: 'error', message: `${t('mail.reader.restoreFailed')} · ${t(errorKey(e))}` });
    }
  };
  const detail = body.data?.detail;
  const ourDomains = new Set((mailbox.data?.domains ?? []).map((d) => d.domain.toLowerCase()));
  const isOurs = (a: string) => a === m.ourAddress.toLowerCase() || ourDomains.has(domainOf(a));
  const open = (mode: ReplyMode, text = '') => setAnswer((a) => ({ mode, text, seq: (a?.seq ?? 0) + 1 }));
  const composer =
    answer && detail && parsed
      ? (() => {
          const initialState = replyMail(detail, answer.mode, quotedText(parsed), isOurs, parsed.replyTo);
          return { ...initialState, text: answer.text };
        })()
      : null;

  const markUnread = async () => {
    try {
      onChanged(await api.patchMessage(m.id, { read: false }));
    } catch (e) {
      toast({ tone: 'error', message: `${t('mail.reader.updateFailed')} · ${t(errorKey(e))}` });
    }
  };

  return (
    <section aria-label={m.subject} className="flex min-w-0 flex-1 flex-col">
      <div role="toolbar" aria-label={t('mail.reader.toolbar')} className="flex h-[45px] shrink-0 items-center justify-between border-b border-border-default px-section">
        <div className="flex items-center gap-tight">
          <Button variant="ghost" size="sm" icon={Reply} disabled={!parsed} onClick={() => open('reply')}>
            {t('mail.reader.reply')}
          </Button>
          <Button variant="ghost" size="sm" icon={ReplyAll} disabled={!parsed} onClick={() => open('replyAll')}>
            {t('mail.reader.replyAll')}
          </Button>
          <Button variant="ghost" size="sm" icon={Forward} disabled={!parsed} onClick={() => open('forward')}>
            {t('mail.reader.forward')}
          </Button>
          {m.folder === 'archive' || m.folder === 'trash' ? (
            <Button variant="ghost" size="sm" icon={ArchiveRestore} onClick={restore}>
              {t('mail.reader.restore')}
            </Button>
          ) : null}
          {m.folder !== 'archive' ? <IconButton icon={Archive} label={t('mail.reader.archive')} size="sm" onClick={() => move('archive')} /> : null}
          {m.folder !== 'trash' ? <IconButton icon={Trash2} label={t('mail.reader.delete')} size="sm" onClick={() => move('trash')} /> : null}
          <IconButton icon={Mail} label={t('mail.reader.markUnread')} size="sm" onClick={markUnread} />
          <LabelPicker selected={m.labelIds} onChange={(ids) => onLabels(m, ids)} />
        </div>
        {body.data ? <span className="text-caption text-text-muted">{t('mail.reader.thread', { n: body.data.threadCount })}</span> : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-block p-section">
          <div className="flex flex-col gap-inline">
            <h2 className="text-heading-1 font-semibold break-words">{m.subject || '—'}</h2>
            <LabelChips ids={m.labelIds} />
          </div>
          <div className="flex items-start gap-control">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-pill border border-border-default bg-bg-subtle text-label font-medium text-text-muted">
              {initial(m.from.name, m.from.address)}
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-x-inline text-body-sm">
                <span className="font-semibold">{m.from.name || m.from.address}</span>
                {m.from.name ? <span className="text-caption text-text-muted">{m.from.address}</span> : null}
                <ArrowRight size={14} className="text-icon-default" aria-hidden />
                <span className="text-caption">{m.ourAddress}</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-inline text-caption">
                {authPassed(m.auth) ? (
                  <span className="flex items-center gap-tight text-status-success">
                    <ShieldCheck size={14} aria-hidden />
                    {t('mail.reader.authPass')}
                  </span>
                ) : authFailed(m.auth) ? (
                  <span className="flex items-center gap-tight text-status-error">
                    <ShieldAlert size={14} aria-hidden />
                    {t('mail.reader.authFail')}
                  </span>
                ) : null}
                {remote && !allowRemote ? (
                  <>
                    <span className="text-text-muted">·</span>
                    <RemoteImagesNote onShow={() => setAllowRemote(true)} />
                  </>
                ) : null}
              </div>
            </div>
            <span className="shrink-0 text-caption text-text-muted">{readerTime(m.date, lang)}</span>
          </div>

          {body.error && !body.data ? (
            <ErrorState inline title={t('mail.reader.bodyError')} error={body.error} onRetry={body.retry} />
          ) : !parsed ? (
            <div aria-busy="true" className="flex flex-col gap-inline">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : (
            <MailFrame doc={srcDoc} title={m.subject} />
          )}

          {urls.files.length > 0 ? (
            <ul aria-label={t('mail.reader.attachment')} className="flex flex-wrap gap-inline">
              {urls.files.map((f, i) => (
                <li key={i}>
                  <a
                    href={f.url}
                    download={f.filename ?? 'attachment'}
                    className="flex items-center gap-inline rounded-card border border-border-default bg-bg-subtle px-control py-inline hover:bg-bg-default"
                  >
                    <FileText size={18} strokeWidth={1.5} className="text-icon-default" aria-hidden />
                    <span className="flex flex-col">
                      <span className="text-label font-medium">{f.filename ?? t('mail.reader.attachment')}</span>
                      <span className="text-caption text-text-muted">
                        {t('mail.reader.attachmentSize', { type: (f.mimeType.split('/')[1] ?? f.mimeType).toUpperCase(), size: fileSize(f.size, lang) })}
                      </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : null}

          {composer && detail ? (
            <div ref={composerRef}>
              <Composer
                key={answer!.seq}
                layout="inline"
                title={t(MODE_TITLE[answer!.mode])}
                initial={composer}
                original={originalOf(detail)}
                focus={answer!.mode === 'forward' ? 'to' : 'text'}
                onClose={() => setAnswer(null)}
                onDiscarded={() => setAnswer(null)}
                onSent={() => {
                  setAnswer(null);
                  api.getMessage(m.id).then(onChanged, () => undefined);
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
      {detail && detail.direction === 'in' && !answer ? (
        <AiReplyPanel
          message={detail}
          access={ai.data}
          accessError={ai.error}
          onAccessRetry={ai.retry}
          settings={settings.data}
          onUse={(text) => open('reply', text)}
        />
      ) : null}
    </section>
  );
}

export function ReaderEmpty() {
  const { t } = useT();
  return <EmptyState icon={Mail} title={t('mail.reader.none')} className="min-w-0 flex-1" />;
}
