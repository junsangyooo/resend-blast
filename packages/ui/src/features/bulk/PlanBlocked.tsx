import { Link } from 'react-router';
import { RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { paths } from '../../lib/routes';

/** Workers Free: bulk sending is locked until the plan or the sending method changes (summary and confirm step). */
export function PlanBlocked() {
  const { t } = useT();
  return (
    <p className="text-caption font-medium text-status-error">
      {t('bulk.problem.cf_free')} ·{' '}
      <Link to={paths.settings('sending')} className="text-accent-default hover:underline">
        {t('settings.link.sending')}
      </Link>
    </p>
  );
}

/**
 * Cloudflare mode with the account's plan never read: unknown is not taken as paid (the Worker refuses the send),
 * so bulk sending waits until the limits are read again (summary and confirm step).
 */
export function LimitsUnknown({ onRefresh, refreshing }: { onRefresh: () => void; refreshing: boolean }) {
  const { t } = useT();
  return (
    <div className="flex flex-col items-start gap-tight">
      <p className="text-caption font-medium text-status-warning">{t('bulk.problem.limits_unknown')}</p>
      <Button size="sm" icon={RefreshCw} loading={refreshing} onClick={onRefresh}>
        {t('bulk.limit.refresh')}
      </Button>
    </div>
  );
}
