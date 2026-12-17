import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AlertTriangle, Bell, CheckCheck, CheckSquare, Mail, Newspaper, Send, Check, type LucideIcon } from 'lucide-react';
import type { Notification, NotificationKind } from '@email-blast/api';
import { Button, Chip, EmptyState, ErrorState, IconButton, PageHeader, Skeleton, Tabs, cx, useToast } from '../../components/ui';
import { alertPhrase, alertView } from '../../lib/alerts';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { listTime } from '../../lib/format';
import { useT, type T, type Lang } from '../../lib/i18n';
import { isKey } from '../../lib/i18n/dict';
import { notificationsChanged } from '../../lib/notificationsSync';
import { usePaged } from '../../lib/paged';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { Approvals } from './Approvals';

type Tab = 'all' | 'approvals';

const KIND_ICON: Record<NotificationKind, LucideIcon> = { mail: Mail, briefing: Newspaper, alert: AlertTriangle, send: Send, approval: CheckSquare };

/** Where a notification leads: the message, the send, the approval tab, the briefing, or the alert's fix. */
export function notificationTarget(n: Notification): string | null {
  switch (n.ref?.type) {
    case 'message':
      return paths.mail('inbox', n.ref.id);
    case 'send':
      return paths.history(n.ref.id);
    case 'approval':
      return `${paths.notifications()}?tab=approvals`;
    case 'briefing':
      return `${paths.ai()}?tab=briefings`;
  }
  return n.kind === 'alert' && n.alert ? alertView(n.alert).to : null;
}

/**
 * The row title: alerts show their fixed phrase; a cleared alert its short title with '해제' (numbers from when it
 * started would be stale). Others their own title.
 */
export function notificationTitle(n: Notification, t: T, lang: Lang): string {
  if (n.kind !== 'alert') return n.title;
  const code = n.alert ?? n.title;
  if (n.params.resolved) {
    const key = `alert.${code}.title`;
    return t('notifications.resolved', { title: isKey(key) ? t(key) : t('alert.unknown.title') });
  }
  return alertPhrase(code, lang, n.params) ?? t('alert.unknown.title');
}

/** New mail notifications this close together show as one row. */
const MAIL_WINDOW_MS = 60 * 60_000;

/**
 * One row of the list: a notification (with the ids of repeats merged into it: the same approval asked again),
 * or new mail that arrived close together (one row per hour instead of one per mail).
 */
export type NotificationRow = { type: 'one'; n: Notification; ids: string[]; read: boolean } | { type: 'mail'; items: Notification[]; ids: string[]; read: boolean };

/** The list as rows (input newest first): approval requests for the same item merge; new mail groups per hour. */
export function notificationRows(items: Notification[]): NotificationRow[] {
  const rows: NotificationRow[] = [];
  const approvals = new Map<string, Extract<NotificationRow, { type: 'one' }>>();
  for (const n of items) {
    if (n.kind === 'approval' && n.ref) {
      const seen = approvals.get(n.ref.id);
      if (seen) {
        seen.ids.push(n.id);
        seen.read &&= n.read;
        continue;
      }
    }
    const last = rows.at(-1);
    if (n.kind === 'mail' && last) {
      const head = last.type === 'mail' ? last.items[0]! : last.n.kind === 'mail' ? last.n : null;
      if (head && Date.parse(head.createdAt) - Date.parse(n.createdAt) <= MAIL_WINDOW_MS) {
        const group: NotificationRow = last.type === 'mail' ? last : { type: 'mail', items: [last.n], ids: [...last.ids], read: last.read };
        group.items.push(n);
        group.ids.push(n.id);
        group.read &&= n.read;
        rows[rows.length - 1] = group;
        continue;
      }
    }
    const row: Extract<NotificationRow, { type: 'one' }> = { type: 'one', n, ids: [n.id], read: n.read };
    if (n.kind === 'approval' && n.ref) approvals.set(n.ref.id, row);
    rows.push(row);
  }
  return rows;
}

/** Who sent the grouped mail: sender names in order, without repeats ("Kim · Lee +2"). */
function senders(items: Notification[]): string {
  const names = [...new Set(items.map((n) => n.title.split(' · ')[0]!.trim()).filter(Boolean))];
  return names.length > 3 ? `${names.slice(0, 3).join(' · ')} +${names.length - 3}` : names.join(' · ');
}

const UNREPLIED = paths.mail('inbox', undefined, '?unreplied=1');

/** `/notifications` (`?tab=approvals`): notifications with read marks and links, and the approvals waiting for a person. */
export function NotificationsPage() {
  const { t } = useT();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'approvals' ? 'approvals' : 'all';
  const pending = useQuery(() => api.approvals('pending'), [], { pollMs: 30_000 });
  const waiting = pending.data?.length ?? 0;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader title={t('notifications.title')} />
      <div className="min-h-0 flex-1 overflow-y-auto px-section py-block">
        <div className="mx-auto max-w-[880px]">
          <Tabs
            label={t('notifications.tabs')}
            value={tab}
            onChange={(next) => setParams(next === 'all' ? {} : { tab: next }, { replace: true })}
            items={[
              { id: 'all', label: t('notifications.tab.all') },
              { id: 'approvals', label: t('notifications.tab.approvals'), badge: waiting ? waiting : undefined },
            ]}
          >
            {tab === 'all' ? <NotificationList /> : <Approvals pending={pending} />}
          </Tabs>
        </div>
      </div>
    </div>
  );
}

function NotificationList() {
  const { t, lang } = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const rows = usePaged((cursor) => api.notifications({ cursor, unread: unreadOnly || undefined }), [unreadOnly], { key: (n) => n.id });
  const [markingAll, setMarkingAll] = useState(false);

  const markRead = async (ids: string[] | 'all') => {
    await api.markNotifications(ids);
    rows.set((items) => items.map((n) => (ids === 'all' || ids.includes(n.id) ? { ...n, read: true } : n)));
    notificationsChanged();
  };
  const markAll = async () => {
    setMarkingAll(true);
    try {
      await markRead('all');
      toast({ message: t('notifications.markedAll'), tone: 'success' });
    } catch (e) {
      toast({ message: `${t('notifications.markFailed')} · ${t(errorKey(e))}`, tone: 'error' });
    } finally {
      setMarkingAll(false);
    }
  };
  const markRow = (r: NotificationRow) => markRead(r.ids).catch((e: unknown) => toast({ message: `${t('notifications.markFailed')} · ${t(errorKey(e))}`, tone: 'error' }));
  const openRow = (r: NotificationRow) => {
    if (!r.read) void markRow(r);
    const to = r.type === 'mail' ? paths.mail('inbox') : notificationTarget(r.n);
    if (to) navigate(to);
  };
  const anyUnread = rows.items?.some((n) => !n.read) ?? false;

  return (
    <div className="flex flex-col gap-control">
      <div className="flex items-center gap-inline">
        <Chip pressed={unreadOnly} onPressedChange={setUnreadOnly}>
          {t('notifications.unreadOnly')}
        </Chip>
        <span className="flex-1" />
        <Button size="sm" icon={CheckCheck} onClick={() => void markAll()} loading={markingAll} disabled={!anyUnread}>
          {t('notifications.markAll')}
        </Button>
      </div>
      {rows.error ? (
        <ErrorState title={t('notifications.loadError')} error={rows.error} onRetry={rows.retry} />
      ) : rows.items === undefined ? (
        <div aria-busy className="flex flex-col gap-inline">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : rows.items.length === 0 ? (
        <EmptyState icon={Bell} title={unreadOnly ? t('notifications.emptyUnread') : t('notifications.empty')} description={unreadOnly ? undefined : t('notifications.emptyHint')} />
      ) : (
        <>
          <ul className="overflow-hidden rounded-card border border-border-default">
            {notificationRows(rows.items).map((r) => {
              const n = r.type === 'mail' ? r.items[0]! : r.n;
              const Icon = KIND_ICON[n.kind] ?? Bell;
              const title = r.type === 'mail' ? t('notifications.mailGroup', { n: r.items.length }) : notificationTitle(n, t, lang);
              const body = r.type === 'mail' ? senders(r.items) : n.body;
              const repeats = r.type === 'one' && r.ids.length > 1 ? r.ids.length : 0;
              return (
                <li key={n.id} className={cx('flex items-start gap-inline border-b border-border-default last:border-b-0', !r.read && 'bg-bg-selected/40')}>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <button type="button" onClick={() => openRow(r)} className="flex min-w-0 flex-1 items-start gap-control px-block py-control text-left hover:bg-bg-subtle">
                      <span className="relative mt-hair shrink-0">
                        <Icon size={18} strokeWidth={1.5} className={n.kind === 'alert' ? 'text-status-warning' : 'text-icon-default'} aria-label={t(`notifications.kind.${n.kind}`)} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-hair">
                        <span className="flex items-center gap-inline">
                          {r.read ? (
                            <span className="size-2 shrink-0" aria-hidden />
                          ) : (
                            <span className="size-2 shrink-0 rounded-pill bg-accent-default" role="img" aria-label={t('notifications.unread')} />
                          )}
                          <span className={cx('min-w-0 flex-1 truncate text-body-strong', r.read ? 'font-medium' : 'font-semibold')} title={title}>
                            {title}
                          </span>
                          {repeats ? <span className="shrink-0 text-caption text-text-muted">{t('notifications.repeat', { n: repeats })}</span> : null}
                          <span className="shrink-0 text-caption text-text-muted">{listTime(n.createdAt, lang, t('mail.time.yesterday'))}</span>
                        </span>
                        {body ? <span className="line-clamp-2 text-body-sm break-words text-text-muted">{body}</span> : null}
                      </span>
                    </button>
                    {/* Under the body, in line with it (a link cannot sit inside the row button). */}
                    {n.kind === 'briefing' ? (
                      <div className="-mt-tight flex gap-control px-block pb-control">
                        <span className="w-[18px] shrink-0" aria-hidden />
                        <Link to={UNREPLIED} className="text-label font-medium text-accent-default hover:underline">
                          {t('notifications.open.unreplied')}
                        </Link>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex w-10 shrink-0 justify-center pt-control">
                    {!r.read ? <IconButton icon={Check} size="sm" label={t('notifications.markRead')} onClick={() => void markRow(r)} /> : null}
                  </div>
                </li>
              );
            })}
          </ul>
          {rows.moreError ? <ErrorState inline title={t('common.loadFailed')} error={rows.moreError} onRetry={rows.loadMore} /> : null}
          {rows.hasMore ? (
            <div>
              <Button size="sm" onClick={rows.loadMore} loading={rows.loadingMore}>
                {t('notifications.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
