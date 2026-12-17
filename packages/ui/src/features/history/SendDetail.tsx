import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, CircleStop, Inbox, Play, RotateCcw, Search, Users, XCircle } from 'lucide-react';
import type { MessageSummary, RecipientStatus, SendDetail as Send, SendRecipient } from '@email-blast/api';
import { Badge, Button, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Table, useToast, type Tone } from '../../components/ui';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { alertPhrase, alertView } from '../../lib/alerts';
import { api } from '../../lib/api';
import { count, dateTime, listTime, zoneLabel } from '../../lib/format';
import { useT, type Key, type T } from '../../lib/i18n';
import { usePaged } from '../../lib/paged';
import { useQuery } from '../../lib/query';
import { isMailFolder, paths } from '../../lib/routes';
import { useDebounced } from '../../lib/useDebounced';
import { describeFailure } from './failure';
import { Progress } from './Progress';
import { EVENT_COUNTS, SEND_POLL_MS, StatusBadge, isActive, retryTimedOut, sendActions, stopFact, tracksEvents } from './status';

const COUNT_KEYS = ['queued', 'sent', 'failed', 'skipped', 'delivered', 'opened', 'bounced', 'complained', 'replied'] as const;
const RECIPIENT_STATUSES: RecipientStatus[] = ['queued', 'sent', 'failed', 'skipped'];
const RECIPIENT_TONE: Record<RecipientStatus, Tone> = { queued: 'neutral', sent: 'accent', failed: 'error', skipped: 'warning' };

/** The badge a recipient gets: a sent mail shows how far it got (complaint and bounce over delivery). */
export function recipientBadge(r: SendRecipient): { key: Key; tone: Tone } {
  if (r.status === 'sent') {
    if (r.complainedAt) return { key: 'history.recipient.complained', tone: 'error' };
    if (r.bouncedAt) return { key: 'history.recipient.bounced', tone: 'error' };
    if (r.deliveredAt) return { key: 'history.recipient.delivered', tone: 'success' };
  }
  return { key: `history.recipient.${r.status}`, tone: RECIPIENT_TONE[r.status] };
}

type Action = 'stop' | 'resume' | 'cancel' | 'retry';
const DONE: Record<Action, Key> = { stop: 'history.stopped', resume: 'history.resumed', cancel: 'history.canceled', retry: 'history.retried' };

/** `/history/:id`: one send's status, counts, recipients and replies, with stop / resume / cancel / retry failed. */
export function SendDetail({ id }: { id: string }) {
  const { t, lang } = useT();
  const toast = useToast();
  const [poll, setPoll] = useState(false);
  const send = useQuery(() => api.getSend(id), [id], { pollMs: poll ? SEND_POLL_MS : undefined });
  const lists = useQuery(() => api.lists(), []);
  const [action, setAction] = useState<Action | null>(null);
  const active = send.data ? isActive(send.data.status) : false;
  useEffect(() => setPoll(active), [active]);

  if (send.error && !send.data) {
    return (
      <Frame>
        <PageHeader title={t('history.title')} back={{ to: paths.history() }} />
        <ErrorState title={t('history.detail.loadError')} error={send.error} onRetry={send.retry} className="flex-1" />
      </Frame>
    );
  }
  const s = send.data;
  const can = s ? sendActions(s) : null;
  const tracked = s ? tracksEvents(s) : true;
  const stopText = (c: Send['counts']) => {
    const f = stopFact(c);
    return t(f.key, { n: count(f.left, lang), m: count(f.inFlight, lang) });
  };

  const run = async (a: Action) => {
    const next =
      a === 'stop' ? await api.stopSend(id) : a === 'resume' ? await api.resumeSend(id) : a === 'retry' ? await api.retryFailedSend(id) : await api.cancelSchedule(id);
    send.set((prev) => (prev ? { ...prev, ...next } : prev));
    send.retry();
    toast({ message: t(DONE[a]), tone: 'success' });
  };

  return (
    <Frame>
      <PageHeader
        back={{ to: paths.history() }}
        title={s ? s.name : <Skeleton className="h-6 w-56" />}
        subtitle={s ? <StatusBadge status={s.status} /> : null}
        actions={
          s && can ? (
            <>
              {can.cancel ? (
                <Button icon={XCircle} variant="danger" onClick={() => setAction('cancel')}>
                  {t('history.cancel')}
                </Button>
              ) : null}
              {can.stop ? (
                <Button icon={CircleStop} variant="danger" onClick={() => setAction('stop')}>
                  {t('history.stop')}
                </Button>
              ) : null}
              {can.resume ? (
                <Button icon={Play} variant="primary" onClick={() => setAction('resume')}>
                  {t('history.resume')}
                </Button>
              ) : null}
              {can.retry ? (
                <Button icon={RotateCcw} variant={can.resume ? 'secondary' : 'primary'} onClick={() => setAction('retry')}>
                  {t('history.retry')}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-section py-block">
        {!s ? (
          <div aria-busy className="flex flex-col gap-block">
            <Skeleton className="h-24 w-full rounded-card" />
            <Skeleton className="h-20 w-full rounded-card" />
            <Skeleton className="h-64 w-full rounded-card" />
          </div>
        ) : (
          <div className="mx-auto flex max-w-[1040px] flex-col gap-section">
            {send.error ? <ErrorState inline title={t('history.detail.loadError')} error={send.error} onRetry={send.retry} /> : null}
            {s.alert && (s.status === 'paused' || s.status === 'failed') ? <SendAlert code={s.alert} /> : null}
            <Overview send={s} listNames={lists.data?.filter((l) => s.listIds.includes(l.id)).map((l) => l.name) ?? (lists.error ? [] : undefined)} />
            <section aria-labelledby="send-counts" className="flex flex-col gap-control">
              <h2 id="send-counts" className="text-heading-2 font-semibold">
                {t('history.counts')}
              </h2>
              <div className="flex items-center gap-control">
                <Progress send={s} wide />
              </div>
              <dl className="grid grid-cols-[repeat(auto-fit,minmax(96px,1fr))] gap-inline">
                {COUNT_KEYS.filter((k) => tracked || !(EVENT_COUNTS as readonly string[]).includes(k)).map((k) => (
                  <div key={k} className="flex flex-col gap-hair rounded-card border border-border-default px-control py-inline">
                    <dt className="text-caption text-text-muted">{t(`history.count.${k}`)}</dt>
                    <dd className="text-heading-2 font-semibold">{count(s.counts[k], lang)}</dd>
                  </div>
                ))}
                {tracked ? null : (
                  // Cloudflare reports no delivery, opens, bounces or complaints: one card says so instead of four zeros.
                  <div className="col-span-2 flex flex-col gap-hair rounded-card border border-dashed border-border-default px-control py-inline">
                    <dt className="text-caption text-text-muted">{EVENT_COUNTS.map((k) => t(`history.count.${k}`)).join(' · ')}</dt>
                    <dd className="text-body-sm font-medium text-text-muted">{t('history.untracked')}</dd>
                  </div>
                )}
              </dl>
            </section>
            <Recipients id={id} version={`${s.status}:${s.counts.queued}:${s.counts.sent}`} />
            <Replies id={id} />
          </div>
        )}
      </div>

      {s ? (
        <ConfirmDialog
          open={action !== null}
          onClose={() => setAction(null)}
          danger={action === 'stop' || action === 'cancel'}
          title={action ? t(`history.${action}Title`, { name: s.name }) : ''}
          description={
            action === 'cancel'
              ? t('history.cancelFact', { n: count(s.counts.queued, lang) })
              : action === 'stop'
                ? stopText(s.counts)
                : action === 'retry'
                  ? t('history.retryFact', { n: count(s.counts.failed, lang) })
                  : t('history.resumeFact', { n: count(s.counts.queued, lang) })
          }
          confirmLabel={action ? t(`history.${action}`) : ''}
          onConfirm={() => run(action!)}
        >
          {action === 'retry' && retryTimedOut(s.counts) ? (
            <p className="flex items-center gap-inline text-body-sm">
              <AlertTriangle size={16} strokeWidth={1.75} className="shrink-0 text-status-warning" aria-hidden />
              {t(retryTimedOut(s.counts)!.key, { n: count(retryTimedOut(s.counts)!.n, lang) })}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">{children}</div>;
}

/**
 * The status code that paused or failed the send, with the place that fixes it. Its numbers (the reset time of a
 * limit) come from the matching active alert; without one the phrase says the time is unknown.
 */
function SendAlert({ code }: { code: string }) {
  const { t, tAny, lang } = useT();
  const alerts = useQuery(() => api.alerts(), [code]);
  const view = alertView(code);
  const params = alerts.data?.find((a) => a.code === code)?.params ?? {};
  return (
    <div role="alert" className="flex items-center gap-control rounded-card border border-status-warning/40 bg-bg-warning px-block py-control text-body-sm">
      <AlertTriangle size={18} strokeWidth={1.75} className="shrink-0 text-status-warning" aria-hidden />
      <span className="min-w-0 flex-1 font-medium">{alertPhrase(code, lang, params) ?? t('alert.unknown.title')}</span>
      {view.to && view.actionKey ? (
        <Link to={view.to} className="shrink-0 text-label font-medium text-accent-default hover:underline">
          {tAny(view.actionKey, 'alert.unknown.action')}
        </Link>
      ) : null}
    </div>
  );
}

function Overview({ send: s, listNames }: { send: Send; listNames: string[] | undefined }) {
  const { t, lang } = useT();
  const rows: [Key, ReactNode][] = [
    ['history.info.subject', s.subject || '—'],
    ['history.info.from', s.fromName ? `${s.fromName} <${s.from}>` : s.from],
    ['history.info.mode', s.mode === 'resend' ? 'Resend' : 'Cloudflare'],
    ...(s.purpose ? ([['history.info.purpose', t(`bulk.purpose.${s.purpose}`)]] as [Key, ReactNode][]) : []),
    ['history.info.lists', listNames ? listNames.join(' · ') || '—' : '…'],
    ['history.info.created', dateTime(s.createdAt, lang)],
  ];
  if (s.scheduledAt) rows.push(['history.info.scheduled', `${dateTime(s.scheduledAt, lang, s.timezone)} · ${zoneLabel(s.timezone, new Date(s.scheduledAt))}`]);
  if (s.startedAt) rows.push(['history.info.started', dateTime(s.startedAt, lang)]);
  if (s.finishedAt) rows.push(['history.info.finished', dateTime(s.finishedAt, lang)]);
  return (
    <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-block gap-y-inline rounded-card border border-border-default p-block text-body-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-text-muted">{t(k)}</dt>
          <dd className="min-w-0 truncate" title={typeof v === 'string' ? v : undefined}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One line of what happened to a recipient: why it was skipped, the failure, or its latest events. */
export function recipientDetail(r: SendRecipient, t: T, time: (iso: string) => string): string {
  if (r.status === 'skipped') return r.skipReason ? t(`history.skip.${r.skipReason}`) : '—';
  if (r.status === 'failed') return r.error ?? '—';
  const events: [Key, string | null][] = [
    ['history.event.complained', r.complainedAt],
    ['history.event.bounced', r.bouncedAt],
    ['history.event.replied', r.repliedAt],
    ['history.event.opened', r.openedAt],
    ['history.event.delivered', r.deliveredAt],
    ['history.event.delayed', r.delayedAt],
    ['history.event.sent', r.sentAt],
  ];
  const seen = events.filter((e): e is [Key, string] => e[1] !== null);
  return seen.length ? seen.map(([k, at]) => t(k, { at: time(at) })).join(' · ') : '—';
}

function Recipients({ id, version }: { id: string; version: string }) {
  const { t, lang } = useT();
  const [status, setStatus] = useState<RecipientStatus | ''>('');
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim(), 300);
  const rows = usePaged((cursor) => api.sendRecipients(id, { status: status || undefined, q: query || undefined, cursor }), [id, status, query], { key: (r) => r.email });
  const { retry } = rows;
  // Counts moved (sending, resumed): reload the first page so statuses on screen follow.
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    retry();
  }, [version, retry]);
  const time = (iso: string) => dateTime(iso, lang);

  return (
    <section aria-labelledby="send-recipients" className="flex flex-col gap-control">
      <div className="flex flex-wrap items-center gap-inline">
        <h2 id="send-recipients" className="mr-auto text-heading-2 font-semibold">
          {t('history.recipients')}
        </h2>
        <Select size="sm" aria-label={t('history.recipients.filter')} value={status} onChange={(e) => setStatus(e.target.value as RecipientStatus | '')} className="w-[140px]">
          <option value="">{t('history.recipients.all')}</option>
          {RECIPIENT_STATUSES.map((r) => (
            <option key={r} value={r}>
              {t(`history.recipient.${r}`)}
            </option>
          ))}
        </Select>
        <Input
          icon={Search}
          size="sm"
          subtle
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('history.recipients.search')}
          aria-label={t('history.recipients.search')}
          className="w-[260px]"
        />
      </div>
      {rows.error ? (
        <ErrorState title={t('history.recipients.error')} error={rows.error} onRetry={rows.retry} />
      ) : rows.items === undefined ? (
        <div aria-busy className="flex flex-col gap-inline">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : rows.items.length === 0 ? (
        <EmptyState icon={query || status ? Search : Users} title={query || status ? t('history.recipients.noMatch') : t('history.recipients.empty')} />
      ) : (
        <>
          <Table<SendRecipient>
            label={t('history.recipients')}
            rows={rows.items}
            rowKey={(r) => r.email}
            columns={[
              {
                key: 'email',
                header: t('history.col.email'),
                width: '30%',
                cell: (r) => (
                  <span className="block max-w-[300px] truncate" title={r.email}>
                    {r.email}
                  </span>
                ),
              },
              {
                key: 'name',
                header: t('history.col.recipient'),
                width: '16%',
                cell: (r) => (
                  <span className="block max-w-[160px] truncate" title={r.name ?? ''}>
                    {r.name || '—'}
                  </span>
                ),
              },
              {
                key: 'status',
                header: t('history.col.status'),
                width: '90px',
                cell: (r) => {
                  const b = recipientBadge(r);
                  return <Badge tone={b.tone}>{t(b.key)}</Badge>;
                },
              },
              {
                key: 'detail',
                header: t('history.col.detail'),
                cell: (r) => {
                  if (r.status === 'failed' && r.error) return <FailureDetail error={r.error} />;
                  const text = recipientDetail(r, t, time);
                  return (
                    <span className={r.status === 'failed' ? 'block max-w-[420px] truncate text-status-error' : 'block max-w-[420px] truncate text-text-muted'} title={text}>
                      {text}
                    </span>
                  );
                },
              },
            ]}
          />
          {rows.moreError ? <ErrorState inline title={t('common.loadFailed')} error={rows.moreError} onRetry={rows.loadMore} /> : null}
          {rows.hasMore ? (
            <div>
              <Button size="sm" onClick={rows.loadMore} loading={rows.loadingMore}>
                {t('history.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

/** A failure as a short cause with its SMTP code ('주소 없음 (550 5.1.1)'); the server's own words open below. */
function FailureDetail({ error }: { error: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const f = describeFailure(error);
  if (!f.kind) {
    return (
      <span className="block max-w-[420px] truncate text-status-error" title={f.raw}>
        {f.raw}
      </span>
    );
  }
  return (
    <span className="flex max-w-[420px] flex-col gap-hair">
      <span className="flex min-w-0 items-center gap-inline">
        <span className="truncate text-status-error">
          {t(`history.failure.${f.kind}`)}
          {f.code ? ` (${f.code})` : ''}
        </span>
        {f.raw !== f.kind ? (
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="shrink-0 text-caption font-medium text-accent-default hover:underline">
            {open ? t('history.failure.rawHide') : t('history.failure.raw')}
          </button>
        ) : null}
      </span>
      {open ? <span className="text-caption break-words whitespace-normal text-text-muted">{f.raw}</span> : null}
    </span>
  );
}

function Replies({ id }: { id: string }) {
  const { t, lang } = useT();
  const rows = usePaged((cursor) => api.listMessages({ sendId: id, cursor }), [id], { key: (m) => m.id });
  return (
    <section aria-labelledby="send-replies" className="flex flex-col gap-control">
      <h2 id="send-replies" className="text-heading-2 font-semibold">
        {t('history.replies')}
      </h2>
      {rows.error ? (
        <ErrorState inline title={t('history.replies.error')} error={rows.error} onRetry={rows.retry} />
      ) : rows.items === undefined ? (
        <Skeleton className="h-12 w-full" />
      ) : rows.items.length === 0 ? (
        <p className="flex items-center gap-inline text-body-sm text-text-muted">
          <Inbox size={16} strokeWidth={1.75} aria-hidden />
          {t('history.replies.empty')}
        </p>
      ) : (
        <ul className="overflow-hidden rounded-card border border-border-default">
          {rows.items.map((m: MessageSummary) => (
            <li key={m.id} className="border-b border-border-default last:border-b-0">
              <Link to={paths.mail(isMailFolder(m.folder) ? m.folder : 'inbox', m.id)} className="flex items-center gap-control px-block py-inline text-body-sm hover:bg-bg-subtle">
                <span className={m.read ? 'size-2 shrink-0' : 'size-2 shrink-0 rounded-pill bg-accent-default'} aria-hidden />
                <span className="w-[200px] shrink-0 truncate font-medium" title={m.from.address}>
                  {m.from.name || m.from.address}
                </span>
                <span className="min-w-0 flex-1 truncate" title={m.subject}>
                  {m.subject || '—'}
                  {m.preview ? <span className="text-text-muted"> · {m.preview}</span> : null}
                </span>
                <span className="shrink-0 text-caption text-text-muted">{listTime(m.date, lang, t('mail.time.yesterday'))}</span>
              </Link>
            </li>
          ))}
          {rows.moreError ? (
            <li className="px-block py-inline">
              <ErrorState inline title={t('common.loadFailed')} error={rows.moreError} onRetry={rows.loadMore} />
            </li>
          ) : null}
          {rows.hasMore ? (
            <li className="px-block py-inline">
              <Button size="sm" onClick={rows.loadMore} loading={rows.loadingMore}>
                {t('history.loadMore')}
              </Button>
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}
