import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { History, Plus } from 'lucide-react';
import type { SendSummary } from '@email-blast/api';
import { Button, EmptyState, ErrorState, PageHeader, Select, Skeleton, Table, buttonClasses } from '../../components/ui';
import { api } from '../../lib/api';
import { useT, type Lang, type T } from '../../lib/i18n';
import { usePaged } from '../../lib/paged';
import { paths } from '../../lib/routes';
import { count, dateTime } from '../../lib/format';
import { SendDetail } from './SendDetail';
import { Progress } from './Progress';
import { SEND_POLL_MS, SEND_STATUSES, StatusBadge, isActive, tracksEvents } from './status';

/** `/history` (`?status=` filter) and `/history/:id`. */
export function HistoryPage() {
  const { id } = useParams();
  return id ? <SendDetail key={id} id={id} /> : <HistoryList />;
}

function HistoryList() {
  const { t, lang } = useT();
  const [params, setParams] = useSearchParams();
  const status = SEND_STATUSES.find((s) => s === params.get('status')) ?? null;
  // Poll only while a send on screen is still moving.
  const [poll, setPoll] = useState(false);
  const sends = usePaged((cursor) => api.sends({ status: status ?? undefined, cursor }), [status], { key: (s) => s.id, pollMs: poll ? SEND_POLL_MS : undefined });
  const anyActive = sends.items?.some((s) => isActive(s.status)) ?? false;
  useEffect(() => setPoll(anyActive), [anyActive]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader
        title={t('history.title')}
        actions={
          <Link to={paths.bulk()} className={buttonClasses('primary')}>
            <Plus size={16} strokeWidth={1.75} aria-hidden />
            {t('history.new')}
          </Link>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-block overflow-y-auto px-section py-block">
        <div className="flex items-center gap-inline">
          <Select
            size="sm"
            aria-label={t('history.filter')}
            value={status ?? ''}
            onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {}, { replace: true })}
            className="w-[180px]"
          >
            <option value="">{t('history.filter.all')}</option>
            {SEND_STATUSES.filter((s) => s !== 'draft').map((s) => (
              <option key={s} value={s}>
                {t(`history.status.${s}`)}
              </option>
            ))}
          </Select>
        </div>
        {sends.error ? (
          <ErrorState title={t('history.loadError')} error={sends.error} onRetry={sends.retry} />
        ) : sends.items === undefined ? (
          <div aria-busy className="flex flex-col gap-inline">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : sends.items.length === 0 ? (
          status ? (
            <EmptyState icon={History} title={t('history.emptyFiltered')} />
          ) : (
            <EmptyState
              icon={History}
              title={t('history.empty')}
              description={t('history.emptyHint')}
              action={
                <Link to={paths.bulk()} className={buttonClasses('primary')}>
                  {t('history.new')}
                </Link>
              }
            />
          )
        ) : (
          <>
            <Table<SendSummary>
              label={t('history.title')}
              rows={sends.items}
              rowKey={(s) => s.id}
              columns={[
                {
                  key: 'name',
                  header: t('history.col.name'),
                  cell: (s) => (
                    <Link to={paths.history(s.id)} className="flex min-w-0 max-w-[420px] flex-col py-tight hover:underline">
                      <span className="truncate font-medium" title={s.name}>
                        {s.name}
                      </span>
                      <span className="truncate text-caption text-text-muted" title={s.subject}>
                        {s.subject}
                      </span>
                    </Link>
                  ),
                },
                { key: 'status', header: t('history.col.status'), width: '110px', cell: (s) => <StatusBadge status={s.status} /> },
                { key: 'progress', header: t('history.col.progress'), width: '180px', cell: (s) => <Progress send={s} /> },
                {
                  key: 'results',
                  header: t('history.col.results'),
                  width: '260px',
                  cell: (s) => (
                    <span className="block truncate text-caption text-text-muted">
                      {tracksEvents(s)
                        ? t('history.results', { delivered: count(s.counts.delivered, lang), opened: count(s.counts.opened, lang), bounced: count(s.counts.bounced, lang) })
                        : t('history.untracked')}
                    </span>
                  ),
                },
                { key: 'time', header: t('history.col.time'), width: '170px', align: 'end', cell: (s) => <span className="text-caption text-text-muted">{sendTime(s, lang, t)}</span> },
              ]}
            />
            {sends.moreError ? <ErrorState inline title={t('common.loadFailed')} error={sends.moreError} onRetry={sends.loadMore} /> : null}
            {sends.hasMore ? (
              <div>
                <Button size="sm" onClick={sends.loadMore} loading={sends.loadingMore}>
                  {t('history.loadMore')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function sendTime(s: SendSummary, lang: Lang, t: T): string {
  if (s.status === 'scheduled' && s.scheduledAt) return t('history.time.scheduled', { at: dateTime(s.scheduledAt, lang) });
  if (s.startedAt) return t('history.time.started', { at: dateTime(s.startedAt, lang) });
  return t('history.time.created', { at: dateTime(s.createdAt, lang) });
}

