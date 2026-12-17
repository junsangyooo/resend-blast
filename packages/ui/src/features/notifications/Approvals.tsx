import { useEffect, useId, useState } from 'react';
import { Check, CheckCheck, Pencil, Sparkles, X } from 'lucide-react';
import { ApiError, type Approval, type ApprovalStatus } from '@email-blast/api';
import { Badge, Button, EmptyState, ErrorState, Input, Skeleton, Textarea, useToast, type Tone } from '../../components/ui';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { readerTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { useQuery, type Query } from '../../lib/query';
import { DraftPreview, type DraftMail } from './DraftPreview';

const STATUS_TONE: Record<ApprovalStatus, Tone> = {
  pending: 'accent',
  revising: 'accent',
  failed: 'error',
  approved: 'success',
  sent: 'success',
  rejected: 'neutral',
};

/** Statuses the Worker lists as pending; of them, pending and failed can be decided (revising waits for the AI). */
export const isOpen = (s: ApprovalStatus) => s === 'pending' || s === 'failed';
export const isWaiting = (s: ApprovalStatus) => isOpen(s) || s === 'revising';

/**
 * The approve request: the content hash of the mail as shown (the Worker refuses it when the draft changed since),
 * and the edited text only when the person changed it.
 */
/**
 * Outbox mail: the summary is the name of the agent token that queued it (empty when the app did). Approvals made
 * before that held the subject there ("subject · +1: file"): those name no agent.
 */
export function agentName(a: Pick<Approval, 'kind' | 'summary' | 'subject'>): string | null {
  const s = a.summary.trim();
  if (a.kind !== 'outbox' || !s || (a.subject.trim() && s.startsWith(a.subject.trim()))) return null;
  return s;
}

export function approveInput(approval: Approval, editing: boolean, text: string): { text?: string; contentHash: string } {
  return editing && text !== approval.draftText ? { text, contentHash: approval.contentHash } : { contentHash: approval.contentHash };
}

/** Everything the approval sends, for DraftPreview. */
export function approvalMail(a: Approval): DraftMail {
  return {
    from: a.from,
    fromName: a.fromName,
    to: a.to,
    cc: a.cc,
    bcc: a.bcc,
    subject: a.subject,
    text: a.draftText,
    html: a.draftHtml,
    attachments: a.attachments,
    forwardOf: a.forwardOf,
    original: a.original,
    quoted: a.quoted ?? null,
  };
}

/** The approve confirmation's fact line: every address that gets the mail (To, Cc and Bcc), and how many are Bcc. */
export function approveFact(a: Pick<Approval, 'to' | 'cc' | 'bcc'>): { key: 'notifications.approval.approveFact' | 'notifications.approval.approveFactBcc'; n: number; bcc: number } {
  const n = a.to.length + a.cc.length + a.bcc.length;
  return { key: a.bcc.length ? 'notifications.approval.approveFactBcc' : 'notifications.approval.approveFact', n, bcc: a.bcc.length };
}

interface Props {
  pending: Query<Approval[]>;
}

/** Approval requests: waiting ones as cards (approve and send, edit, ask the AI to revise, reject) and the decided ones. */
export function Approvals({ pending }: Props) {
  const { t } = useT();
  const all = useQuery(() => api.approvals('all'), []);
  const decided = all.data?.filter((a) => !isWaiting(a.status));

  const changed = (next: Approval) => {
    pending.set((list) => (isWaiting(next.status) ? list?.map((a) => (a.id === next.id ? next : a)) : list?.filter((a) => a.id !== next.id)));
    if (!isWaiting(next.status)) all.retry();
  };
  const stale = () => {
    pending.retry();
    all.retry();
  };

  return (
    <div className="flex flex-col gap-section">
      <section aria-labelledby="approvals-pending" className="flex flex-col gap-control">
        <h2 id="approvals-pending" className="text-heading-2 font-semibold">
          {t('notifications.approvals.pending')}
        </h2>
        {pending.error ? (
          <ErrorState title={t('notifications.approvals.loadError')} error={pending.error} onRetry={pending.retry} />
        ) : pending.data === undefined ? (
          <div aria-busy className="flex flex-col gap-block">
            <Skeleton className="h-48 w-full rounded-card" />
            <Skeleton className="h-48 w-full rounded-card" />
          </div>
        ) : pending.data.length === 0 ? (
          <EmptyState icon={CheckCheck} title={t('notifications.approvals.empty')} description={t('notifications.approvals.emptyHint')} />
        ) : (
          <ul className="flex flex-col gap-block">
            {pending.data.map((a) => (
              <li key={a.id}>
                <ApprovalCard approval={a} onChanged={changed} onStale={stale} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="approvals-decided" className="flex flex-col gap-control">
        <h2 id="approvals-decided" className="text-heading-2 font-semibold">
          {t('notifications.approvals.history')}
        </h2>
        {all.error ? (
          <ErrorState inline title={t('notifications.approvals.loadError')} error={all.error} onRetry={all.retry} />
        ) : decided === undefined ? (
          <Skeleton className="h-24 w-full" />
        ) : decided.length === 0 ? (
          <p className="text-body-sm text-text-muted">{t('notifications.approvals.historyEmpty')}</p>
        ) : (
          <ul className="overflow-hidden rounded-card border border-border-default">
            {decided.map((a) => (
              <DecidedRow key={a.id} approval={a} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** `unconfirmed`: sent with no answer from the carrier in time, so the result is unknown (never shown as sent). */
function StatusBadge({ status, unconfirmed = false }: { status: ApprovalStatus; unconfirmed?: boolean }) {
  const { t } = useT();
  if (status === 'sent' && unconfirmed) return <Badge tone="warning">{t('notifications.approval.status.unconfirmed')}</Badge>;
  return <Badge tone={STATUS_TONE[status]}>{t(`notifications.approval.status.${status}`)}</Badge>;
}

function DecidedRow({ approval: a }: { approval: Approval }) {
  const { t, lang } = useT();
  return (
    <li className="flex items-center gap-control border-b border-border-default px-block py-inline text-body-sm last:border-b-0">
      <StatusBadge status={a.status} unconfirmed={a.unconfirmed} />
      <span className="min-w-0 flex-1 truncate" title={a.subject}>
        <span className="font-medium">{a.subject || '—'}</span>
        <span className="text-text-muted"> · {a.to.join(', ')}</span>
      </span>
      <span className="shrink-0 text-caption text-text-muted">
        {a.decidedAt
          ? t('notifications.approval.decided', { via: t(`notifications.approval.via.${a.decidedVia ?? 'app'}`), at: readerTime(a.decidedAt, lang) })
          : readerTime(a.createdAt, lang)}
      </span>
    </li>
  );
}

/**
 * One approval: what goes out (DraftPreview), approve and send, edit the text, ask the AI to revise, reject. Shared by
 * the Approvals tab and drafts waiting for approval. `onStale` reloads the approvals when the mail changed since it
 * was shown (the Worker refuses the approval with 409).
 */
export function ApprovalCard({ approval: a, onChanged, onStale }: { approval: Approval; onChanged: (a: Approval) => void; onStale?: () => void }) {
  const { t, lang } = useT();
  const toast = useToast();
  const reviseId = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(a.draftText);
  const [instruction, setInstruction] = useState('');
  const [revising, setRevising] = useState(false);
  const [reviseError, setReviseError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState<'approve' | 'reject' | null>(null);
  const [changedSince, setChangedSince] = useState(false);

  // A revised or otherwise changed draft (from here, Telegram or Discord) replaces what is shown.
  useEffect(() => {
    setText(a.draftText);
    setEditing(false);
  }, [a.draftText]);
  useEffect(() => setChangedSince(false), [a.contentHash]);

  const open = isOpen(a.status);
  const busy = revising || a.status === 'revising';

  const revise = async () => {
    if (!instruction.trim()) return;
    setRevising(true);
    setReviseError(null);
    try {
      onChanged(await api.decideApproval(a.id, 'revise', { instruction: instruction.trim() }));
      setInstruction('');
      toast({ message: t('notifications.approval.revised'), tone: 'success' });
    } catch (e) {
      setReviseError(e);
    } finally {
      setRevising(false);
    }
  };

  const agent = agentName(a);
  const fact = approveFact(a);
  return (
    <article aria-label={a.subject || a.summary} className="flex flex-col gap-control rounded-card border border-border-default p-block">
      <header className="flex items-start gap-inline">
        <div className="flex min-w-0 flex-1 flex-col gap-hair">
          <div className="flex items-center gap-inline">
            <Badge>{t(`notifications.approval.kind.${a.kind}`)}</Badge>
            <StatusBadge status={busy ? 'revising' : a.status} unconfirmed={a.unconfirmed} />
            <span className="text-caption text-text-muted">{readerTime(a.createdAt, lang)}</span>
          </div>
          {a.kind === 'outbox' ? (
            agent ? <p className="text-body-sm text-text-muted">{t('notifications.approval.agent', { name: agent })}</p> : null
          ) : a.summary && a.summary !== a.subject ? (
            <p className="text-body-sm text-text-muted">{a.summary}</p>
          ) : null}
        </div>
      </header>

      <DraftPreview
        mail={approvalMail(a)}
        body={
          editing ? (
            <div className="flex flex-col gap-tight">
              {a.draftHtml ? <p className="text-body-sm text-status-warning">{t('notifications.approval.htmlNote')}</p> : null}
              <Textarea aria-label={t('notifications.approval.body')} rows={8} value={text} onChange={(e) => setText(e.target.value)} />
            </div>
          ) : undefined
        }
      />
      {changedSince ? (
        <p role="alert" className="text-body-sm text-status-error">
          {t('notifications.approval.changed')}
        </p>
      ) : null}

      {open ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void revise();
            }}
            className="flex items-end gap-inline"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-tight">
              <label htmlFor={reviseId} className="text-label font-medium">
                {t('notifications.approval.instruction')}
              </label>
              <Input
                id={reviseId}
                size="sm"
                value={instruction}
                maxLength={2000}
                disabled={busy || editing}
                placeholder={t('notifications.approval.instructionPlaceholder')}
                onChange={(e) => setInstruction(e.target.value)}
              />
            </div>
            <Button type="submit" size="md" icon={Sparkles} loading={revising} disabled={!instruction.trim() || editing || a.status === 'revising'}>
              {revising ? t('notifications.approval.revising') : t('notifications.approval.revise')}
            </Button>
          </form>
          {reviseError ? (
            <p role="alert" className="text-body-sm text-status-error">
              {t('notifications.approval.failed')} · {t(errorKey(reviseError))}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-inline border-t border-border-default pt-control">
            <Button variant="primary" icon={Check} disabled={busy} onClick={() => setConfirm('approve')}>
              {t('notifications.approval.approve')}
            </Button>
            <Button
              icon={editing ? X : Pencil}
              disabled={busy}
              onClick={() => {
                if (editing) setText(a.draftText);
                setEditing(!editing);
              }}
            >
              {editing ? t('notifications.approval.editCancel') : t('notifications.approval.edit')}
            </Button>
            <span className="flex-1" />
            <Button variant="ghost" icon={X} disabled={busy} onClick={() => setConfirm('reject')}>
              {t('notifications.approval.reject')}
            </Button>
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={confirm === 'approve'}
        onClose={() => setConfirm(null)}
        danger={false}
        title={t('notifications.approval.approveTitle', { subject: a.subject || '—' })}
        description={t(fact.key, { n: fact.n, bcc: fact.bcc })}
        confirmLabel={t('notifications.approval.approve')}
        onConfirm={async () => {
          try {
            onChanged(await api.decideApproval(a.id, 'approve', approveInput(a, editing, text)));
          } catch (e) {
            // No answer from the carrier in time: maybe sent, never again. No sent toast; the list shows it unconfirmed.
            if (e instanceof ApiError && e.code === 'send_unconfirmed') {
              toast({ message: t('notifications.approval.status.unconfirmed') });
              onStale?.();
              return;
            }
            // The draft changed after it was shown: nothing was sent; show it again instead of sending.
            if (!(e instanceof ApiError && e.code === 'conflict')) throw e;
            setChangedSince(true);
            onStale?.();
            return;
          }
          toast({ message: t('notifications.approval.sent'), tone: 'success' });
        }}
      >
        {editing && text !== a.draftText ? (
          <p className="text-body-sm text-text-muted">{t(a.draftHtml ? 'notifications.approval.htmlNote' : 'notifications.approval.approveEdited')}</p>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'reject'}
        onClose={() => setConfirm(null)}
        title={t('notifications.approval.rejectTitle', { subject: a.subject || '—' })}
        description={t('notifications.approval.rejectFact')}
        confirmLabel={t('notifications.approval.reject')}
        onConfirm={async () => {
          onChanged(await api.decideApproval(a.id, 'reject'));
          toast({ message: t('notifications.approval.rejected'), tone: 'success' });
        }}
      />
    </article>
  );
}
