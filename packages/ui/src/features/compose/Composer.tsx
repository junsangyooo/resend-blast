import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Clock, Paperclip, Send, Trash2, TriangleAlert, X } from 'lucide-react';
import { ApiError, COMPOSE_LIMITS, type SendResult, type SenderOption } from '@email-blast/api';
import { signatureBlock } from '@email-blast/core/mime';
import { Button, Checkbox, ConfirmDialog, IconButton, PageHeader, Select, Skeleton, Spinner, Textarea, cx, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { clockTime, fileSize } from '../../lib/format';
import { useT, type Key } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { useMailbox } from '../mail/mailbox';
import { Attachments } from './Attachments';
import { ProblemLine } from './ProblemLine';
import { RecipientField } from './RecipientField';
import {
  checkCompose,
  alreadySent,
  newSendKey,
  sendInProgress,
  sendUnconfirmed,
  sentFirstVersion,
  isBlank,
  resolveSignature,
  toAttachments,
  toComposeInput,
  toDraftInput,
  type ComposeProblem,
  type ComposeState,
  type Original,
  type SignaturePick,
} from './model';
import { useAutosave } from './useAutosave';

export interface ComposerProps {
  /** Starting state: a new mail, a reply built from the original, or a stored draft. */
  initial: ComposeState;
  /** The answered or forwarded message (quote preview, the .eml a forward carries). */
  original?: Original | null;
  /** page: the /compose screen. inline: under a message in the reader, or in the drafts folder. */
  layout: 'page' | 'inline';
  /** 답장 / 전체답장 / 전달 / 메일 쓰기. */
  title: string;
  /** Closed without sending: the draft (if any) stays in Drafts. */
  onClose: () => void;
  /** Discarded: the draft is deleted. */
  onDiscarded: () => void;
  /** Sent. null when the Worker says this draft was already sent (a repeated send): nothing to open. */
  onSent: (result: SendResult | null) => void;
  /** A draft was created or updated (the drafts list refreshes). */
  onSaved?: (draftId: string) => void;
  /** Where the cursor starts. */
  focus?: 'to' | 'text';
}

const PROBLEM_KEY: Record<ComposeProblem, Key> = {
  from_missing: 'compose.problem.fromMissing',
  from_cannot_send: 'compose.problem.fromCannotSend',
  to_missing: 'compose.problem.toMissing',
  address_invalid: 'compose.problem.addressInvalid',
  too_many_recipients: 'compose.problem.tooManyRecipients',
  subject_missing: 'compose.problem.subjectMissing',
  subject_too_long: 'compose.problem.subjectTooLong',
  text_too_long: 'compose.problem.textTooLong',
  too_many_files: 'compose.problem.tooManyFiles',
  files_too_large: 'compose.problem.filesTooLarge',
};

/** Problems shown as soon as they happen; the rest (things not filled in yet) only after a send attempt. */
const LIVE: ReadonlySet<ComposeProblem> = new Set(['too_many_recipients', 'subject_too_long', 'text_too_long', 'too_many_files', 'files_too_large', 'from_cannot_send']);

const domainOf = (a: string) => a.slice(a.lastIndexOf('@') + 1);
let fileSeq = 0;

/** Senders to offer: the list, plus the reply's own address when it is not registered (catch-all). */
function senderOptions(list: SenderOption[], from: string): SenderOption[] {
  if (!from || list.some((s) => s.address === from)) return list;
  const domain = domainOf(from);
  return [{ address: from, name: null, domain, canSend: list.some((s) => s.domain === domain && s.canSend) }, ...list];
}

export function Composer({ initial, original = null, layout, title, onClose, onDiscarded, onSent, onSaved, focus = 'to' }: ComposerProps) {
  const { t, lang } = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const mailbox = useMailbox();
  const senders = useQuery(() => api.senders(), []);
  const signatures = useQuery(() => api.signatures(), []);
  const [state, setState] = useState<ComposeState>(initial);
  const [version, setVersion] = useState(0);
  const [showCc, setShowCc] = useState(initial.cc.length > 0);
  const [showBcc, setShowBcc] = useState(initial.bcc.length > 0);
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [closing, setClosing] = useState(false);
  const draftId = useRef(initial.draftId);
  /** This window's mail: a second press, or a retry after a lost answer, is refused by the Worker instead of mailing twice. */
  const sendKey = useRef(newSendKey());
  // Set synchronously: a second click or a held Cmd+Enter in the same tick sees it before React re-renders.
  const inFlight = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const subjectId = useId();
  const textId = useId();

  /** A change the person made (autosaved). */
  const edit = (patch: Partial<ComposeState>) => {
    setState((s) => ({ ...s, ...patch }));
    setVersion((v) => v + 1);
  };

  // A new mail starts from the default sender once the list is known (not an edit: nothing to save yet).
  useEffect(() => {
    const list = senders.data;
    if (!list || state.from) return;
    const first = list.find((s) => s.canSend) ?? list[0];
    if (first) setState((s) => ({ ...s, from: first.address }));
  }, [senders.data, state.from]);

  const autosave = useAutosave(state, version, async (s) => {
    const input = toDraftInput(s, signatures.data ?? []);
    // Signatures not loaded yet: keep what the draft has rather than store "none".
    if (!signatures.data && s.signature.kind === 'auto') delete input.signatureId;
    const d = await api.saveDraft(input, draftId.current ?? undefined);
    if (!draftId.current) {
      draftId.current = d.id;
      setState((x) => ({ ...x, draftId: d.id }));
    }
    onSaved?.(d.id);
  });

  const options = useMemo(() => senderOptions(senders.data ?? [], state.from), [senders.data, state.from]);
  const noSender = senders.data !== undefined && !options.some((s) => s.canSend);
  const forwarded = state.forwardOfId && original ? { subject: original.subject, size: original.size } : null;
  const check = checkCompose(state, options, forwarded);
  const shown = check.problems.filter((p) => tried || LIVE.has(p));
  // Problems found while typing (over a limit, sender cannot send) lock Send; their reason is listed above it.
  const locked = check.problems.some((p) => LIVE.has(p));
  const signature = resolveSignature(state.signature, state.from, signatures.data ?? []);
  const defaultSignature = resolveSignature({ kind: 'auto' }, state.from, signatures.data ?? []);
  const busy = sending || discarding;

  const send = async () => {
    if (inFlight.current) return;
    setTried(true);
    if (check.problems.length || noSender) return;
    inFlight.current = true;
    setSending(true);
    setSendError(null);
    try {
      await autosave.stop();
      const attachments = await toAttachments(state.files);
      let result: SendResult | null;
      try {
        result = await api.send(toComposeInput({ ...state, draftId: draftId.current }, attachments, sendKey.current));
      } catch (e) {
        // A repeat of a send that went through (or is going through): done, not an error.
        if (!alreadySent(e)) throw e;
        result = null;
      }
      mailbox.retry();
      const sent = result;
      toast({
        tone: 'success',
        message: t('compose.sent'),
        action: sent ? { label: t('compose.sentOpen'), onClick: () => navigate(paths.mail('sent', sent.message.id)) } : undefined,
      });
      onSent(sent);
    } catch (e) {
      setSendError(e);
      // Unconfirmed: its draft went with the send, so nothing is saved over it (the text stays in the window). An
      // edited window (detail.edited) keeps its draft: the edits go on being saved.
      if (!sendUnconfirmed(e) || (e instanceof ApiError && e.detail?.edited)) autosave.resume();
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  /** Confirmed: stop saving, delete the stored draft. A failure keeps the dialog open with its cause. */
  const discard = async () => {
    setDiscarding(true);
    await autosave.stop();
    try {
      if (draftId.current) await api.deleteDraft(draftId.current);
      onDiscarded();
    } catch (e) {
      autosave.resume();
      throw e;
    } finally {
      setDiscarding(false);
    }
  };

  const close = async () => {
    setClosing(true);
    try {
      await autosave.flush();
      onClose();
    } catch {
      // The status line shows the failed save with a retry; the composer stays open.
    } finally {
      setClosing(false);
    }
  };

  const askDiscard = () => {
    if (isBlank(state) && !draftId.current) onDiscarded();
    else setConfirmDiscard(true);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      // A held key repeats: one send per press.
      if (!e.repeat) void send();
    }
  };

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    edit({ files: [...state.files, ...Array.from(list, (file) => ({ id: `f${++fileSeq}`, file }))] });
  };

  const pickSignature = (v: string) => {
    const pick: SignaturePick = v === 'auto' ? { kind: 'auto' } : v === 'none' ? { kind: 'none' } : { kind: 'id', id: v };
    edit({ signature: pick });
  };

  const sigValue = state.signature.kind === 'id' ? state.signature.id : state.signature.kind;
  const savedTime = autosave.savedAt ? clockTime(autosave.savedAt, lang) : undefined;
  const statusText =
    autosave.status === 'saving'
      ? t('compose.autosave.saving')
      : autosave.status === 'saved' && savedTime
        ? t('compose.autosave.saved', { time: savedTime })
        : autosave.status === 'pending'
          ? t('compose.autosave.pending')
          : null;

  const fields = (
    <div className="flex flex-col">
      {/* From */}
      <div className="flex min-h-[38px] items-center gap-control border-b border-border-default py-tight">
        <span id={`${subjectId}-from`} className="w-[88px] shrink-0 text-label text-text-muted">
          {t('compose.from')}
        </span>
        {senders.data === undefined ? (
          senders.error ? (
            <ProblemLine title={t('compose.sendersFailed')} error={senders.error} onRetry={senders.retry} />
          ) : (
            <Skeleton className="h-5 w-56" />
          )
        ) : (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-control">
            <Select
              size="sm"
              aria-labelledby={`${subjectId}-from`}
              value={state.from}
              disabled={noSender || busy}
              onChange={(e) => edit({ from: e.target.value })}
              className="w-[320px] max-w-full border-transparent"
            >
              {options.length === 0 ? <option value="">{t('compose.fromNone')}</option> : null}
              {options.map((s) => (
                <option key={s.address} value={s.address} disabled={!s.canSend}>
                  {s.name ? `${s.name} <${s.address}>` : s.address}
                </option>
              ))}
            </Select>
            {noSender ? (
              <span className="flex items-center gap-inline text-caption text-status-warning">
                {options.length === 0 ? t('compose.fromNone') : t('compose.fromNoSending')}
                <Link to={paths.settings('sending')} className="font-medium text-accent-hover hover:underline">
                  {t('settings.link.sending')}
                </Link>
              </span>
            ) : null}
          </div>
        )}
      </div>

      <RecipientField
        label={t('compose.to')}
        values={state.to}
        onChange={(to) => edit({ to })}
        disabled={busy}
        autoFocus={focus === 'to'}
        trailing={
          <>
            {!showCc ? (
              <Button size="sm" variant="ghost" onClick={() => setShowCc(true)}>
                {t('compose.cc')}
              </Button>
            ) : null}
            {!showBcc ? (
              <Button size="sm" variant="ghost" onClick={() => setShowBcc(true)}>
                {t('compose.bcc')}
              </Button>
            ) : null}
          </>
        }
      />
      {showCc ? <RecipientField label={t('compose.cc')} values={state.cc} onChange={(cc) => edit({ cc })} disabled={busy} /> : null}
      {showBcc ? <RecipientField label={t('compose.bcc')} values={state.bcc} onChange={(bcc) => edit({ bcc })} disabled={busy} /> : null}

      <div className="flex min-h-[38px] items-center gap-control border-b border-border-default py-tight">
        <label htmlFor={subjectId} className="w-[88px] shrink-0 text-label text-text-muted">
          {t('compose.subject')}
        </label>
        <input
          id={subjectId}
          value={state.subject}
          disabled={busy}
          maxLength={COMPOSE_LIMITS.subject}
          onChange={(e) => edit({ subject: e.target.value })}
          className="h-7 min-w-0 flex-1 bg-transparent text-body font-medium outline-none placeholder:text-text-muted"
          placeholder={state.replyToId || state.forwardOfId ? undefined : t('compose.subjectPlaceholder')}
        />
      </div>
    </div>
  );

  const quote =
    state.quotedText !== null && (state.replyToId || state.forwardOfId) ? (
      <div className="flex flex-col gap-inline">
        <Checkbox
          label={state.forwardOfId ? t('compose.quote.forward') : t('compose.quote.reply')}
          checked={state.quote}
          disabled={busy}
          onChange={(quote) => edit({ quote })}
        />
        {state.quote ? (
          <blockquote className="max-h-40 overflow-y-auto border-l-2 border-border-default pl-control text-body-sm whitespace-pre-wrap text-text-muted">
            {original ? (
              <span className="mb-tight block text-caption">
                {t('compose.quote.attribution', { who: original.from.name || original.from.address })}
              </span>
            ) : null}
            {state.quotedText || t('compose.quote.empty')}
          </blockquote>
        ) : null}
      </div>
    ) : null;

  const body = (
    <div className="flex flex-col gap-block">
      <div className="flex flex-col gap-tight">
        <label htmlFor={textId} className="sr-only">
          {t('compose.text')}
        </label>
        <Textarea
          id={textId}
          value={state.text}
          disabled={busy}
          autoFocus={focus === 'text'}
          rows={layout === 'page' ? 14 : 8}
          onChange={(e) => edit({ text: e.target.value })}
          placeholder={t('compose.textPlaceholder')}
          className="border-transparent px-0"
        />
        {signature ? (
          <pre aria-label={t('compose.signature.preview')} className="font-text text-body-sm whitespace-pre-wrap text-text-muted">
            {signatureBlock({ text: signature.text, logoUrl: null }).text}
          </pre>
        ) : null}
      </div>
      {quote}
      <Attachments
        files={state.files}
        forwarded={forwarded}
        usage={check.files}
        disabled={busy}
        onRemove={(id) => edit({ files: state.files.filter((f) => f.id !== id) })}
      />
    </div>
  );

  const footer = (
    <div className="flex flex-col gap-inline">
      {shown.length ? (
        <ul role="alert" className="flex flex-col gap-hair text-body-sm text-status-error">
          {shown.map((p) => (
            <li key={p}>
              {t(PROBLEM_KEY[p], {
                n: check.recipients,
                max: p === 'too_many_files' ? COMPOSE_LIMITS.attachments : COMPOSE_LIMITS.recipients,
                limit: fileSize(COMPOSE_LIMITS.attachmentBytes, lang),
                addresses: [...check.invalid.to, ...check.invalid.cc, ...check.invalid.bcc].join(', '),
              })}
            </li>
          ))}
        </ul>
      ) : null}
      {sendError && sendInProgress(sendError) ? (
        // Another press of this window is still sending: not sent yet, not failed. The window stays open.
        <p role="status" className="flex items-center gap-inline text-body-sm">
          <Clock size={16} strokeWidth={1.75} className="shrink-0 text-icon-default" aria-hidden />
          {t('common.error.sendInProgress')}
        </p>
      ) : sendError && sentFirstVersion(sendError) ? (
        // An earlier version of this mail went out; these edits did not. Neither sent (no toast) nor a failure to retry.
        <p role="status" className="flex items-center gap-inline text-body-sm">
          <TriangleAlert size={16} strokeWidth={1.75} className="shrink-0 text-status-warning" aria-hidden />
          {t('compose.firstVersionSent')}
        </p>
      ) : sendError && sendUnconfirmed(sendError) ? (
        // The carrier did not answer in time: maybe sent. Not a failure to retry, not a success to toast.
        <p role="status" className="flex items-center gap-inline text-body-sm">
          <TriangleAlert size={16} strokeWidth={1.75} className="shrink-0 text-status-warning" aria-hidden />
          {t('common.error.sendUnconfirmed')}
        </p>
      ) : sendError ? (
        <ProblemLine title={t('compose.sendFailed')} error={sendError} />
      ) : null}
      {autosave.status === 'error' ? <ProblemLine title={t('compose.autosave.failed')} error={autosave.error} onRetry={autosave.retry} /> : null}
      <div className="flex flex-wrap items-center gap-inline">
        <Button variant="primary" icon={Send} onClick={send} loading={sending} disabled={discarding || noSender || locked} title={t('compose.sendShortcut')}>
          {t('compose.send')}
        </Button>
        <Button variant="ghost" icon={Paperclip} onClick={() => fileInput.current?.click()} disabled={busy}>
          {t('compose.files.add')}
        </Button>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
        <Select
          size="sm"
          aria-label={t('compose.signature.label')}
          value={sigValue}
          disabled={busy || signatures.data === undefined}
          onChange={(e) => pickSignature(e.target.value)}
          className="w-[200px]"
        >
          <option value="auto">{defaultSignature ? t('compose.signature.default', { name: defaultSignature.name }) : t('compose.signature.defaultNone')}</option>
          <option value="none">{t('compose.signature.none')}</option>
          {(signatures.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <span className="ml-auto flex items-center gap-inline text-caption text-text-muted" aria-live="polite">
          {autosave.status === 'saving' ? <Spinner /> : null}
          {[statusText, state.files.length ? t('compose.files.notSaved') : null].filter(Boolean).join(' · ')}
        </span>
        <IconButton icon={Trash2} label={t('compose.discard')} onClick={askDiscard} disabled={busy} />
      </div>
      {signatures.error && !signatures.data ? <ProblemLine title={t('compose.signaturesFailed')} error={signatures.error} onRetry={signatures.retry} /> : null}
    </div>
  );

  const discardDialog = (
    <ConfirmDialog
      open={confirmDiscard}
      onClose={() => setConfirmDiscard(false)}
      title={t('compose.discardTitle')}
      description={draftId.current ? t('compose.discardDraft') : t('compose.discardText')}
      confirmLabel={t('compose.discard')}
      onConfirm={discard}
    />
  );

  if (layout === 'page') {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col" onKeyDown={onKeyDown}>
        <PageHeader
          title={title}
          actions={
            <Button variant="ghost" onClick={close} loading={closing} disabled={busy}>
              {t('common.close')}
            </Button>
          }
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-[880px] flex-col gap-block px-section py-block">
            {fields}
            {body}
          </div>
        </div>
        <div className="border-t border-border-default px-section py-control">
          <div className="mx-auto max-w-[880px]">{footer}</div>
        </div>
        {discardDialog}
      </div>
    );
  }

  return (
    <section aria-label={title} className={cx('flex flex-col gap-block rounded-card border border-border-default bg-bg-default p-block shadow-overlay')} onKeyDown={onKeyDown}>
      <div className="flex items-center justify-between">
        <h2 className="text-heading-2 font-semibold">{title}</h2>
        <IconButton icon={X} label={t('compose.closeKeep')} size="sm" onClick={close} disabled={busy || closing} />
      </div>
      {fields}
      {body}
      {footer}
      {discardDialog}
    </section>
  );
}
