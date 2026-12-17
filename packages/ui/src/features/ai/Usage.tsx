import { Link } from 'react-router';
import { BarChart3 } from 'lucide-react';
import type { AiUsage } from '@email-blast/api';
import { Badge, EmptyState, ErrorState, Skeleton, Table } from '../../components/ui';
import { Meter } from '../../components/ui/Meter';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { count, dayLabel, usd } from '../../lib/format';

/** AI usage: today and this month against the budget, this month by task, and the last 30 days. */
export function Usage() {
  const { t } = useT();
  const q = useQuery(() => api.aiUsage(), []);
  if (q.error) return <ErrorState title={t('ai.usage.error')} error={q.error} onRetry={q.retry} />;
  if (!q.data) {
    return (
      <div aria-busy className="flex flex-col gap-block">
        <div className="grid grid-cols-2 gap-block">
          <Skeleton className="h-28 rounded-card" />
          <Skeleton className="h-28 rounded-card" />
        </div>
        <Skeleton className="h-40 rounded-card" />
      </div>
    );
  }
  return <UsageView usage={q.data} />;
}

export function UsageView({ usage: u }: { usage: AiUsage }) {
  const { t, lang } = useT();
  const daysMax = Math.max(0, ...u.recent.map((d) => d.costUsd));
  return (
    <div className="flex flex-col gap-section">
      <div className="grid grid-cols-2 gap-block">
        <BudgetCard title={t('ai.usage.today')} cost={u.today.costUsd} requests={u.today.requests} budget={u.budget.dailyUsd} />
        <BudgetCard title={t('ai.usage.month')} cost={u.month.costUsd} requests={u.month.requests} budget={u.budget.monthlyUsd} />
      </div>
      <p className="text-caption text-text-muted">{t('ai.usage.scope')}</p>
      {u.priceUnknown ? (
        <p className="flex flex-wrap items-center gap-inline text-caption text-text-muted">
          <Badge tone="warning">{t('ai.usage.priceUnknown')}</Badge>
          <span>{t('ai.usage.priceUnknownHint')}</span>
        </p>
      ) : null}

      <section aria-labelledby="ai-usage-tasks" className="flex flex-col gap-control">
        <h2 id="ai-usage-tasks" className="text-heading-2 font-semibold">
          {t('ai.usage.tasks')}
        </h2>
        {u.tasks.length === 0 ? (
          <p className="text-body-sm text-text-muted">{t('ai.usage.none')}</p>
        ) : (
          <Table
            label={t('ai.usage.tasks')}
            rows={u.tasks}
            rowKey={(r) => r.task}
            columns={[
              { key: 'task', header: t('ai.usage.col.task'), cell: (r) => t(`ai.usage.task.${r.task}`) },
              { key: 'cost', header: t('ai.usage.col.cost'), align: 'end', width: '140px', cell: (r) => usd(r.costUsd, lang) },
              { key: 'requests', header: t('ai.usage.col.requests'), align: 'end', width: '120px', cell: (r) => count(r.requests, lang) },
            ]}
          />
        )}
      </section>

      <section aria-labelledby="ai-usage-days" className="flex flex-col gap-control">
        <h2 id="ai-usage-days" className="text-heading-2 font-semibold">
          {t('ai.usage.daily')}
        </h2>
        {u.recent.length === 0 ? (
          <EmptyState icon={BarChart3} title={t('ai.usage.none')} />
        ) : (
          <ul className="flex flex-col gap-tight">
            {u.recent.map((d) => (
              <li key={d.day} className="grid grid-cols-[72px_minmax(0,1fr)_88px_88px] items-center gap-control text-body-sm">
                <span className="text-text-muted tabular-nums">{dayLabel(d.day, lang)}</span>
                <Meter kind="plain" label={dayLabel(d.day, lang)} value={d.costUsd} max={daysMax || null} />
                <span className="text-right tabular-nums">{usd(d.costUsd, lang)}</span>
                <span className="text-right text-caption text-text-muted tabular-nums">{t('ai.usage.requests', { n: count(d.requests, lang) })}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function BudgetCard({ title, cost, requests, budget }: { title: string; cost: number; requests: number; budget: number | null }) {
  const { t, lang } = useT();
  const over = budget !== null && cost >= budget;
  return (
    <section aria-label={title} className="flex flex-col gap-inline rounded-card border border-border-default p-block">
      <div className="flex items-baseline gap-inline">
        <h2 className="text-label font-medium text-text-muted">{title}</h2>
        {over ? <span className="text-caption font-medium text-status-error">{t('ai.usage.over')}</span> : null}
        <span className="ml-auto text-caption text-text-muted">{t('ai.usage.requests', { n: count(requests, lang) })}</span>
      </div>
      <div className="text-heading-1 font-semibold tabular-nums">{usd(cost, lang)}</div>
      <Meter label={title} value={cost} max={budget} />
      <div className="flex items-center gap-inline text-caption text-text-muted">
        <span>{budget !== null ? t('ai.usage.of', { used: usd(cost, lang), limit: usd(budget, lang) }) : t('ai.usage.noBudget', { used: usd(cost, lang) })}</span>
        <Link to={paths.settings('ai')} className="ml-auto font-medium text-accent-default hover:underline">
          {t('ai.usage.setBudget')}
        </Link>
      </div>
    </section>
  );
}
