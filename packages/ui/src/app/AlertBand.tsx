import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { TriangleAlert } from 'lucide-react';
import { ApiError, type Alert } from '@email-blast/api';
import { cx } from '../components/ui';
import { api } from '../lib/api';
import { alertPhrase, alertView, bandAlerts } from '../lib/alerts';
import { useT } from '../lib/i18n';
import { useQuery } from '../lib/query';
import { paths } from '../lib/routes';

const REFRESH_MS = 60_000;

function isOffline(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'network' || e.alert === 'offline');
}

const LINK = 'shrink-0 rounded-control px-tight text-label font-medium text-accent-hover hover:underline';

/**
 * Pinned alerts (GET /api/alerts, every 60 s) above everything until they are resolved: one row with the first
 * alert in band order (receiving, sending, AI, other; its phrase with params, e.g. the resume time) and its fix
 * link, plus a count link to the rest. An unreachable Worker shows the offline phrase with the last time the
 * Worker answered; any other failure of the alerts call itself (404 before the route exists) shows nothing,
 * because the screens below report their own errors.
 */
export function AlertBand() {
  const { t, tAny, lang } = useT();
  const alerts = useQuery(() => api.alerts(), [], { pollMs: REFRESH_MS });
  const offline = isOffline(alerts.error);
  // Each successful poll is a sync with the Worker (the data is a fresh array every time).
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  useEffect(() => {
    if (alerts.data) setSyncedAt(new Date().toISOString());
  }, [alerts.data]);
  const pinned: Alert[] = offline ? [] : bandAlerts(alerts.data ?? []);
  const top = pinned[0];
  if (!offline && !top) return null;

  let title: string;
  let action: ReactNode = null;
  if (offline) {
    title = alertPhrase('offline', lang, { syncedAt }) ?? t('alert.offline.title');
    action = (
      <button type="button" onClick={alerts.retry} className={LINK}>
        {t('common.retry')}
      </button>
    );
  } else {
    const v = alertView(top.code);
    title = alertPhrase(top.code, lang, top.params) ?? tAny(v.titleKey, 'alert.unknown.title');
    if (v.to && v.actionKey) {
      action = (
        <Link to={v.to} className={LINK}>
          {tAny(v.actionKey, 'alert.unknown.action')}
        </Link>
      );
    }
  }

  return (
    <section aria-label={t('app.alerts.label')} role="status" className="flex h-9 shrink-0 items-center gap-inline border-b border-border-default bg-bg-warning px-block text-label">
      <TriangleAlert size={16} strokeWidth={1.75} className="shrink-0 text-status-warning" aria-hidden />
      <span className="min-w-0 truncate font-medium">{title}</span>
      {pinned.length > 1 ? (
        <Link to={paths.notifications()} className={cx(LINK, 'text-text-muted')}>
          · {t('app.alerts.more', { n: pinned.length - 1 })}
        </Link>
      ) : null}
      <span className="flex-1" />
      {action}
    </section>
  );
}
