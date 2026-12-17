import { Link } from 'react-router';
import { Newspaper } from 'lucide-react';
import { EmptyState, ErrorState, Skeleton, buttonClasses } from '../../components/ui';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { count, dateTime } from '../../lib/format';
import { useMailMeta } from '../mail/mailbox';

/** The daily briefings the Worker wrote, newest first. */
export function Briefings() {
  const { t, lang } = useT();
  const { settings } = useMailMeta();
  const q = useQuery(() => api.briefings(), []);
  if (q.error) return <ErrorState title={t('ai.briefings.error')} error={q.error} onRetry={q.retry} />;
  if (!q.data) {
    return (
      <div aria-busy className="flex flex-col gap-block">
        <Skeleton className="h-40 rounded-card" />
        <Skeleton className="h-40 rounded-card" />
      </div>
    );
  }
  if (q.data.length === 0) {
    const b = settings.data?.ai.briefing;
    return (
      <EmptyState
        icon={Newspaper}
        title={b && !b.enabled ? t('ai.briefings.off') : t('ai.briefings.empty')}
        description={b?.enabled ? t('ai.briefings.emptyOn', { time: b.time }) : undefined}
        action={
          <Link to={paths.settings('ai')} className={buttonClasses('secondary', 'sm')}>
            {t('ai.briefings.settings')}
          </Link>
        }
      />
    );
  }
  return (
    <ul className="flex flex-col gap-block">
      {q.data.map((b) => (
        <li key={b.id}>
          <article aria-label={dateTime(b.createdAt, lang)} className="flex flex-col gap-inline rounded-card border border-border-default p-block">
            <header className="flex items-baseline gap-inline">
              <h2 className="text-body-strong font-semibold">{t('ai.briefings.period', { from: dateTime(b.from, lang), to: dateTime(b.to, lang) })}</h2>
              <span className="ml-auto text-caption text-text-muted">{t('ai.briefings.count', { n: count(b.messageCount, lang) })}</span>
            </header>
            <p className="text-body-sm break-words whitespace-pre-wrap">{b.text}</p>
            <Link to={paths.mail('inbox', undefined, '?unreplied=1')} className="self-start text-label font-medium text-accent-default hover:underline">
              {t('ai.briefings.unreplied')}
            </Link>
          </article>
        </li>
      ))}
    </ul>
  );
}
