import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronDown, ChevronUp, CircleAlert, CircleCheck, Clock, CornerDownLeft, RotateCcw, Sparkles, X } from 'lucide-react';
import type { AiReplyDraft, AiUsageReport, CliId, MessageDetail, Settings } from '@email-blast/api';
import { Button, ErrorState, Input, Skeleton, Spinner, cx } from '../../components/ui';
import { api, host } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { ProblemLine } from '../compose/ProblemLine';
import { approvalNote, autoDraftExcluded, draftLimit, usageText, type AiAccess, type ApprovalNote } from './ai';

interface Props {
  message: MessageDetail;
  access: AiAccess | undefined;
  accessError: unknown;
  onAccessRetry: () => void;
  settings: Settings | undefined;
  /** "답장에 넣기": open the reply composer with this text. */
  onUse: (text: string) => void;
}

/** What the panel shows, the same for both ways of making a draft. */
interface View {
  text: string | null;
  /** A stored failure (Worker) or the last call's error. */
  problem: unknown;
  model: string | null;
  usage: AiUsageReport | null;
  previous: string | null;
}

/** AI reply draft, fixed under a received message (first three lines; more on demand). */
export function AiReplyPanel({ message, access, accessError, onAccessRetry, settings, onUse }: Props) {
  const { t } = useT();
  if (access === undefined) {
    if (!accessError) return null;
    return (
      <Shell>
        <ErrorState inline title={t('mail.ai.checkFailed')} error={accessError} onRetry={onAccessRetry} />
      </Shell>
    );
  }
  if (access.kind === 'none') {
    return (
      <Shell>
        <p className="flex flex-wrap items-center gap-inline text-body-sm text-text-muted">
          <Sparkles size={16} strokeWidth={1.5} className="text-icon-default" aria-hidden />
          {t('mail.ai.off')}
          <Link to={paths.settings('ai')} className="font-medium text-accent-hover hover:underline">
            {t('mail.ai.setup')}
          </Link>
        </p>
      </Shell>
    );
  }
  // Mail already answered gets no draft on its own.
  const auto = Boolean(settings?.ai.replyDrafts.enabled) && !message.replied && !(settings && autoDraftExcluded(message, settings));
  return access.kind === 'worker' ? (
    <WorkerDraft message={message} auto={auto} onUse={onUse} />
  ) : (
    <HostDraft message={message} cli={access.cli} auto={auto} onUse={onUse} />
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { t } = useT();
  return (
    <section aria-label={t('mail.ai.title')} className="shrink-0 border-t border-border-default bg-bg-subtle px-section py-control">
      {children}
    </section>
  );
}

/** Stored drafts made by the Worker's API key. */
function WorkerDraft({ message, auto, onUse }: { message: MessageDetail; auto: boolean; onUse: (text: string) => void }) {
  const stored = useQuery(() => api.aiDraft(message.id), [message.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** The request the daily count or the budget held back, for "그래도 생성". */
  const [held, setHeld] = useState<{ instruction?: string } | null>(null);
  const tried = useRef(false);

  // Drafts on open and the panel's own buttons go through the limits; only "그래도 생성" forces.
  const make = async (instruction?: string, force = false) => {
    setBusy(true);
    setError(null);
    setHeld(null);
    try {
      const d = await api.makeAiDraft(message.id, instruction, { force });
      stored.set(() => d);
    } catch (e) {
      setError(e);
      if (draftLimit(e)) setHeld({ instruction });
      // The Worker keeps a failed row with its status code; show what it stored.
      api.aiDraft(message.id).then((d) => stored.set(() => d), () => undefined);
    } finally {
      setBusy(false);
    }
  };

  const restore = async (text: string) => {
    setBusy(true);
    setError(null);
    try {
      const d = await api.saveAiDraftText(message.id, text);
      stored.set(() => ({ ...d, previousText: null }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  // Generate on open (Settings › AI › reply drafts), once per message.
  useEffect(() => {
    if (auto && stored.data === null && !tried.current) {
      tried.current = true;
      void make();
    }
  }, [auto, stored.data]);

  const d: AiReplyDraft | null | undefined = stored.data;
  if (d === undefined && !busy) {
    return (
      <Shell>
        {stored.error ? <LoadError error={stored.error} onRetry={stored.retry} /> : <Skeleton className="h-5 w-2/3" />}
      </Shell>
    );
  }
  const view: View = {
    text: d?.status === 'ready' && d.text ? d.text : null,
    problem: error ?? (d?.status === 'failed' ? (d.alert ?? 'ai_failed') : null),
    model: d?.model ?? null,
    usage: null,
    previous: d?.previousText ?? null,
  };
  return (
    <DraftBody
      view={view}
      approval={approvalNote(d?.approval, message.replied)}
      busy={busy}
      onMake={(instruction) => make(instruction)}
      onForce={held ? () => void make(held.instruction, true) : undefined}
      onRestore={restore}
      onUse={onUse}
    />
  );
}

/** Drafts made on this machine (local CLI); kept on this screen only. */
function HostDraft({ message, cli, auto, onUse }: { message: MessageDetail; cli?: CliId; auto: boolean; onUse: (text: string) => void }) {
  const [view, setView] = useState<View>({ text: null, problem: null, model: null, usage: null, previous: null });
  const [busy, setBusy] = useState(false);
  const tried = useRef(false);
  const running = useRef<AbortController | null>(null);

  // Leaving the message (or the screen) cancels the request, and the host stops the CLI it started.
  useEffect(() => () => running.current?.abort(), [message.id]);

  const make = async (instruction?: string) => {
    running.current?.abort();
    const ac = new AbortController();
    running.current = ac;
    setBusy(true);
    setView((v) => ({ ...v, problem: null }));
    try {
      const r = await host.replyDraft({ via: 'cli', ...(cli ? { cli } : {}), messageId: message.id, ...(instruction ? { instruction } : {}) }, ac.signal);
      if (!ac.signal.aborted) setView((v) => ({ text: r.text, problem: null, model: r.usage.model, usage: r.usage, previous: v.text }));
    } catch (e) {
      if (!ac.signal.aborted) setView((v) => ({ ...v, problem: e }));
    } finally {
      if (running.current === ac) {
        running.current = null;
        setBusy(false);
      }
    }
  };

  useEffect(() => {
    if (auto && !tried.current) {
      tried.current = true;
      void make();
    }
  }, [auto]);

  const restore = async (text: string) => setView((v) => ({ ...v, text, previous: null, usage: null }));
  return <DraftBody view={view} busy={busy} onMake={make} onRestore={restore} onUse={onUse} />;
}

function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useT();
  return <ProblemLine title={t('mail.ai.loadFailed')} error={error} onRetry={onRetry} />;
}

function DraftBody({
  view,
  approval = null,
  busy,
  onMake,
  onForce,
  onRestore,
  onUse,
}: {
  view: View;
  /** The reply approval made from this draft (Worker drafts with approvals on). */
  approval?: ApprovalNote | null;
  busy: boolean;
  onMake: (instruction?: string) => Promise<void>;
  /** Set when the daily count or the budget held the last request back: make it anyway. */
  onForce?: () => void;
  onRestore: (text: string) => Promise<void>;
  onUse: (text: string) => void;
}) {
  const { t } = useT();
  const limit = onForce ? draftLimit(view.problem) : null;
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  const remake = (e: FormEvent) => {
    e.preventDefault();
    void onMake(instruction.trim() || undefined).then(() => setInstruction(''));
  };

  const header = (
    <div className="flex items-center gap-inline">
      <Sparkles size={16} strokeWidth={1.5} className="text-accent-default" aria-hidden />
      <h3 className="text-label font-semibold">{t('mail.ai.title')}</h3>
      {busy ? (
        <span className="flex items-center gap-tight text-caption text-text-muted" role="status">
          <Spinner size={12} />
          {t('mail.ai.making')}
        </span>
      ) : null}
      {view.text ? (
        <Button size="sm" variant="ghost" icon={open ? ChevronDown : ChevronUp} className="ml-auto" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? t('mail.ai.collapse') : t('mail.ai.expand')}
        </Button>
      ) : null}
    </div>
  );

  // A reply went out (through the approval, or by hand): the draft is only shown, never offered again.
  if (approval?.done) {
    return (
      <Shell>
        <div className="flex flex-col gap-inline">
          {header}
          {view.text ? <p className={cx('text-body-sm whitespace-pre-wrap break-words text-text-muted', open ? 'max-h-[40vh] overflow-y-auto' : 'line-clamp-3')}>{view.text}</p> : null}
          <ApprovalLine note={approval} />
        </div>
      </Shell>
    );
  }

  if (!view.text) {
    return (
      <Shell>
        <div className="flex flex-col gap-inline">
          {header}
          {approval ? <ApprovalLine note={approval} /> : null}
          {limit && onForce ? (
            <LimitLine limit={limit} busy={busy} onForce={onForce} />
          ) : view.problem ? (
            <ProblemLine title={t('mail.ai.failed')} error={view.problem} onRetry={busy ? undefined : () => void onMake()} />
          ) : !busy ? (
            <div className="flex items-center gap-control">
              <span className="text-body-sm text-text-muted">{t('mail.ai.empty')}</span>
              <Button size="sm" icon={Sparkles} onClick={() => void onMake()}>
                {t('mail.ai.make')}
              </Button>
            </div>
          ) : null}
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex flex-col gap-inline">
        {header}
        <p className={cx('text-body-sm whitespace-pre-wrap break-words', open ? 'max-h-[40vh] overflow-y-auto' : 'line-clamp-3')}>{view.text}</p>
        {/* Model, tokens and cost are a detail: only with the expanded draft. */}
        {open && !busy ? <UsageLine view={view} /> : null}
        {approval ? <ApprovalLine note={approval} /> : null}
        {limit && onForce ? (
          <LimitLine limit={limit} busy={busy} onForce={onForce} />
        ) : view.problem ? (
          <ProblemLine title={t('mail.ai.failed')} error={view.problem} />
        ) : null}
        <div className="flex flex-wrap items-center gap-inline">
          <Button size="sm" variant="primary" icon={CornerDownLeft} onClick={() => onUse(view.text!)} disabled={busy}>
            {t('mail.ai.use')}
          </Button>
          <form onSubmit={remake} className="flex min-w-[240px] flex-1 items-center gap-tight">
            <Input
              size="sm"
              value={instruction}
              maxLength={1000}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder={t('mail.ai.instruction')}
              aria-label={t('mail.ai.instructionLabel')}
              disabled={busy}
              className="flex-1"
            />
            <Button size="sm" type="submit" loading={busy}>
              {t('mail.ai.remake')}
            </Button>
          </form>
          {view.previous ? (
            <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => void onRestore(view.previous!)} disabled={busy}>
              {t('mail.ai.restore')}
            </Button>
          ) : null}
        </div>
      </div>
    </Shell>
  );
}

/** Held back by the daily draft count or the AI budget: the reason, the way to Settings › AI, and "그래도 생성". */
function LimitLine({ limit, busy, onForce }: { limit: 'daily' | 'budget'; busy: boolean; onForce: () => void }) {
  const { t } = useT();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-inline gap-y-tight text-body-sm">
      <CircleAlert size={16} strokeWidth={1.75} className="shrink-0 text-status-warning" aria-hidden />
      <span className="font-medium">{t(limit === 'budget' ? 'ai.draft.limit.budget' : 'ai.draft.limit.daily')}</span>
      <Link to={paths.settings('ai')} className="rounded-control text-label font-medium text-accent-hover hover:underline">
        {t('mail.ai.setup')}
      </Link>
      <Button size="sm" icon={Sparkles} onClick={onForce} disabled={busy}>
        {t('ai.draft.force')}
      </Button>
    </div>
  );
}

/** Where the draft's reply approval stands: waiting (with the way to Approvals), rejected, or the reply that went out. */
function ApprovalLine({ note }: { note: ApprovalNote }) {
  const { t } = useT();
  const Icon = note.kind === 'open' ? Clock : note.kind === 'rejected' ? X : CircleCheck;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-inline gap-y-tight text-body-sm text-text-muted">
      <Icon size={16} strokeWidth={1.75} className={cx('shrink-0', note.done ? 'text-status-success' : 'text-icon-default')} aria-hidden />
      <span>{t(`ai.draft.approval.${note.kind}`, { via: t(`notifications.approval.via.${note.via}`) })}</span>
      {note.kind === 'open' ? (
        <Link to={`${paths.notifications()}?tab=approvals`} className="rounded-control text-label font-medium text-accent-hover hover:underline">
          {t('ai.draft.approval.openLink')}
        </Link>
      ) : null}
    </p>
  );
}

function UsageLine({ view }: { view: View }) {
  const { t, lang } = useT();
  const text = view.usage ? usageText(view.usage, t, lang) : view.model;
  return text ? <p className="truncate text-caption text-text-muted">{text}</p> : null;
}
