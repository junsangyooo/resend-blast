import { Link } from 'react-router';
import { Bot, Sparkles } from 'lucide-react';
import type { Approval, Draft, SendResult } from '@email-blast/api';
import { Badge, ErrorState, Skeleton } from '../../components/ui';
import { api } from '../../lib/api';
import { readerTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { ApprovalCard, isWaiting } from '../notifications/Approvals';
import { Composer } from './Composer';
import { fromDraft, originalOf } from './model';

interface Props {
  draftId: string;
  onClose: () => void;
  /** Sent or discarded: the draft is gone. */
  onGone: (sent?: SendResult) => void;
  onSaved: () => void;
}

/** One draft: editable when it is the person's own, read-only while it waits for approval. */
export function DraftPane({ draftId, onClose, onGone, onSaved }: Props) {
  const { t } = useT();
  const draft = useQuery(() => api.getDraft(draftId), [draftId]);
  const d = draft.data;
  const originalId = d ? (d.forwardOfId ?? d.replyToId) : null;
  // The answered message: quote attribution and the forwarded .eml size. Missing (deleted) is not fatal.
  const original = useQuery(originalId ? () => api.getMessage(originalId).then(originalOf) : null, [originalId]);

  if (!d) {
    return draft.error ? (
      <ErrorState title={t('compose.loadFailed')} error={draft.error} onRetry={draft.retry} className="flex-1" />
    ) : (
      <div className="flex flex-col gap-control p-section" aria-busy="true">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (originalId && original.data === undefined && !original.error) {
    return (
      <div className="p-section" aria-busy="true">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (d.status !== 'draft') {
    return (
      <PendingDraft
        draft={d}
        onDecided={(a) => {
          // Approved (sent) or rejected: the drafts list changes; a revision stays open with its new text.
          if (isWaiting(a.status)) draft.retry();
          else onGone();
        }}
        onStale={draft.retry}
      />
    );
  }

  const title = d.forwardOfId ? t('compose.forward') : d.replyToId ? t('compose.reply') : t('compose.draftTitle');
  return (
    <div className="flex-1 overflow-y-auto p-section">
      <Composer
        key={d.id}
        layout="inline"
        title={title}
        initial={fromDraft(d)}
        original={original.data ?? null}
        focus="text"
        onClose={onClose}
        onDiscarded={() => onGone()}
        onSent={(r) => onGone(r ?? undefined)}
        onSaved={onSaved}
      />
    </div>
  );
}

/** Who wrote a draft that is not the person's: the agent's name or "AI". */
export function DraftAuthor({ author }: { author: Draft['author'] }) {
  const { t } = useT();
  if (author.kind === 'user') return null;
  const Icon = author.kind === 'ai' ? Sparkles : Bot;
  return (
    <Badge tone="accent" className="gap-tight">
      <Icon size={12} strokeWidth={1.75} aria-hidden />
      {author.kind === 'ai' ? t('compose.author.ai') : t('compose.author.agent', { name: author.name ?? '' })}
    </Badge>
  );
}

const APPROVALS = `${paths.notifications()}?tab=approvals`;

/**
 * A draft an agent or the AI wrote, waiting for approval. When its approval is found, the same card as the
 * Approvals tab (everything that goes out, approve and send, edit, revise, reject); otherwise read-only with a
 * link to the Approvals tab.
 */
function PendingDraft({ draft: d, onDecided, onStale }: { draft: Draft; onDecided: (a: Approval) => void; onStale: () => void }) {
  const { t, lang } = useT();
  const approvals = useQuery(() => api.approvals('pending'), [d.id, d.updatedAt]);
  const approval = approvals.data?.find((a) => a.draftId === d.id) ?? null;
  const head = (
    <>
      <div className="flex flex-wrap items-center gap-inline">
        <Badge tone="warning">{t('compose.pending.badge')}</Badge>
        <DraftAuthor author={d.author} />
        <span className="text-caption text-text-muted">{readerTime(d.updatedAt, lang)}</span>
      </div>
      <h2 className="text-heading-1 font-semibold break-words">{d.subject || t('compose.noSubject')}</h2>
    </>
  );
  if (approvals.data === undefined && !approvals.error) {
    return (
      <div className="flex-1 p-section" aria-busy="true">
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (approval) {
    return (
      <article className="flex-1 overflow-y-auto p-section">
        <div className="flex flex-col gap-block">
          {head}
          <ApprovalCard
            approval={approval}
            onChanged={(next) => {
              approvals.set((list) => list?.map((a) => (a.id === next.id ? next : a)));
              onDecided(next);
            }}
            onStale={() => {
              approvals.retry();
              onStale();
            }}
          />
        </div>
      </article>
    );
  }
  const rows: [string, string][] = [
    [t('compose.from'), d.fromName ? `${d.fromName} <${d.from ?? ''}>` : (d.from ?? '')],
    [t('compose.to'), d.to.join(', ')],
    ...(d.cc.length ? ([[t('compose.cc'), d.cc.join(', ')]] as [string, string][]) : []),
    ...(d.bcc.length ? ([[t('compose.bcc'), d.bcc.join(', ')]] as [string, string][]) : []),
  ];
  return (
    <article className="flex-1 overflow-y-auto p-section">
      <div className="flex flex-col gap-block">
        {head}
        <dl className="grid grid-cols-[88px_1fr] gap-x-control gap-y-tight text-body-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-text-muted">{k}</dt>
              <dd className="min-w-0 break-words">{v || '—'}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-inline rounded-card bg-bg-warning px-block py-control text-body-sm">
          <span>{t('compose.pending.note')}</span>
          <Link to={APPROVALS} className="font-medium text-accent-hover hover:underline">
            {t('compose.pending.open')}
          </Link>
        </div>
        <pre className="font-text text-body whitespace-pre-wrap break-words">{d.text}</pre>
        {d.quote && d.quotedText ? (
          <blockquote className="border-l-2 border-border-default pl-control text-body-sm whitespace-pre-wrap text-text-muted">{d.quotedText}</blockquote>
        ) : null}
      </div>
    </article>
  );
}
