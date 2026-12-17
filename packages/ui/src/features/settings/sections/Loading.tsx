import { ErrorState, Skeleton } from '../../../components/ui';
import { useT } from '../../../lib/i18n';
import type { Query } from '../../../lib/query';

/** Until a section's data is known: skeleton rows, or the failure with retry (never an empty form). */
export function SectionPending({ query, rows = 4 }: { query: Pick<Query<unknown>, 'error' | 'retry'>; rows?: number }) {
  const { t } = useT();
  if (query.error) return <ErrorState title={t('common.loadFailed')} error={query.error} onRetry={query.retry} />;
  return (
    <div className="flex flex-col gap-block" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex flex-col gap-tight">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-[38px] w-full" />
        </div>
      ))}
    </div>
  );
}
