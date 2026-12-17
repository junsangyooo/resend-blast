import { useNavigate } from 'react-router';
import { FilePenLine, PenSquare } from 'lucide-react';
import type { Draft } from '@email-blast/api';
import { Button, EmptyState, ErrorState, Skeleton, cx } from '../../components/ui';
import { api } from '../../lib/api';
import { listTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { useQuery, type Query } from '../../lib/query';
import { paths } from '../../lib/routes';
import { DraftAuthor, DraftPane } from '../compose';

/** /mail/drafts/:draftId? — the person's drafts and the ones waiting for approval, and the open one. */
export function DraftsView({ draftId, search }: { draftId: string | null; search: string }) {
  const { t } = useT();
  const navigate = useNavigate();
  const mine = useQuery(() => api.drafts('draft'), []);
  const pending = useQuery(() => api.drafts('pending_approval'), []);
  const open = (id?: string) => navigate(paths.mail('drafts', id, search));
  const refresh = () => {
    mine.retry();
    pending.retry();
  };

  return (
    <div className="flex h-full min-h-0">
      <section aria-label={t('mail.folder.drafts')} className="flex h-full w-[var(--width-list)] shrink-0 flex-col border-r border-border-default">
        <header className="flex items-center justify-between gap-inline border-b border-border-default p-block">
          <h1 className="text-heading-2 font-semibold">{t('mail.folder.drafts')}</h1>
          <Button size="sm" icon={PenSquare} onClick={() => navigate(paths.compose())}>
            {t('compose.title')}
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Group title={t('mail.drafts.mine')} q={mine} selectedId={draftId} onOpen={open} />
          <Group title={t('mail.drafts.pending')} q={pending} selectedId={draftId} onOpen={open} pending />
          {mine.data?.length === 0 && pending.data?.length === 0 ? (
            <EmptyState
              icon={FilePenLine}
              title={t('mail.drafts.empty')}
              description={t('mail.drafts.emptyHint')}
              action={
                <Button size="sm" icon={PenSquare} onClick={() => navigate(paths.compose())}>
                  {t('compose.title')}
                </Button>
              }
            />
          ) : null}
        </div>
      </section>
      {draftId ? (
        <section className="flex min-w-0 flex-1 flex-col">
          <DraftPane
            key={draftId}
            draftId={draftId}
            onClose={() => {
              refresh();
              open();
            }}
            onGone={() => {
              refresh();
              open();
            }}
            onSaved={mine.retry}
          />
        </section>
      ) : (
        <EmptyState icon={FilePenLine} title={t('mail.drafts.none')} className="min-w-0 flex-1" />
      )}
    </div>
  );
}

function Group({ title, q, selectedId, onOpen, pending }: { title: string; q: Query<Draft[]>; selectedId: string | null; onOpen: (id: string) => void; pending?: boolean }) {
  const { t } = useT();
  // An empty group says nothing (the folder's empty state covers both).
  if (q.data && q.data.length === 0) return null;
  return (
    <div>
      <h2 className="sticky top-0 z-10 flex items-center gap-inline border-b border-border-default bg-bg-subtle px-block py-tight text-caption font-medium text-text-muted">
        {title}
        {q.data ? <span>{q.data.length}</span> : null}
      </h2>
      {q.data === undefined ? (
        q.error ? (
          <div className="p-block">
            <ErrorState inline title={t('mail.drafts.loadFailed')} error={q.error} onRetry={q.retry} />
          </div>
        ) : (
          <ul aria-busy="true" aria-label={t('common.loading')}>
            <li className="flex flex-col gap-tight border-b border-border-default px-block py-control">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-4 w-4/5" />
            </li>
          </ul>
        )
      ) : (
        <ul>
          {q.data.map((d) => (
            <DraftRow key={d.id} d={d} selected={d.id === selectedId} onOpen={() => onOpen(d.id)} pending={pending} />
          ))}
        </ul>
      )}
    </div>
  );
}

function DraftRow({ d, selected, onOpen, pending }: { d: Draft; selected: boolean; onOpen: () => void; pending?: boolean }) {
  const { t, lang } = useT();
  const to = d.to.length ? d.to.join(', ') : t('mail.drafts.noRecipient');
  const kind = d.forwardOfId ? t('compose.forward') : d.replyToId ? t('compose.reply') : null;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={selected ? 'true' : undefined}
        className={cx('flex w-full flex-col gap-hair border-b border-border-default px-block py-control text-left', selected ? 'bg-bg-selected' : 'hover:bg-bg-subtle')}
      >
        <span className="flex h-[22px] items-center gap-inline">
          <span className={cx('min-w-0 flex-1 truncate text-body-strong font-medium', !d.to.length && 'text-text-muted')}>{to}</span>
          <span className="shrink-0 text-caption text-text-muted">{listTime(d.updatedAt, lang, t('mail.time.yesterday'))}</span>
        </span>
        <span className="flex items-center gap-tight">
          {kind ? <span className="shrink-0 text-caption font-medium text-text-muted">{kind}</span> : null}
          <span className="min-w-0 flex-1 truncate text-body-sm">{d.subject || t('compose.noSubject')}</span>
          {pending ? <DraftAuthor author={d.author} /> : null}
        </span>
        <span className="truncate text-caption text-text-muted">{d.text.replace(/\s+/g, ' ').trim() || ' '}</span>
      </button>
    </li>
  );
}
