import { Link } from 'react-router';
import { CircleAlert } from 'lucide-react';
import { ApiError } from '@email-blast/api';
import { Button, cx } from '../../components/ui';
import { alertView } from '../../lib/alerts';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';

/** The status code behind a failure (an ApiError's alert, or a stored code such as an AI draft's). */
export function alertOf(error: unknown): string | null {
  if (typeof error === 'string') return error;
  return error instanceof ApiError ? error.alert : null;
}

/**
 * One-line failure in place: what failed · why, then the fix (a link to the screen that solves the status
 * code, e.g. AI 설정 for ai_key_invalid) and/or a retry. `error` is a thrown error or a stored alert code.
 */
export function ProblemLine({ title, error, onRetry, className }: { title: string; error: unknown; onRetry?: () => void; className?: string }) {
  const { t, tAny } = useT();
  const code = alertOf(error);
  const view = code ? alertView(code) : null;
  const cause = typeof error === 'string' ? tAny(view!.titleKey, 'common.error.unknown') : t(errorKey(error));
  return (
    <div role="alert" className={cx('flex flex-wrap items-center gap-x-inline gap-y-tight text-body-sm', className)}>
      <CircleAlert size={16} strokeWidth={1.75} className="shrink-0 text-status-error" aria-hidden />
      <span className="font-medium">{title}</span>
      <span className="text-text-muted">· {cause}</span>
      {view?.to && view.actionKey ? (
        <Link to={view.to} className="rounded-control text-label font-medium text-accent-hover hover:underline">
          {tAny(view.actionKey, 'alert.unknown.action')}
        </Link>
      ) : null}
      {onRetry ? (
        <Button size="sm" variant="ghost" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      ) : null}
    </div>
  );
}
