import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { useT } from '../../lib/i18n';
import { errorKey } from '../../lib/errors';
import { Button } from './Button';
import { cx } from './cx';

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  /** A button that resolves it ('메일 쓰기', '필터 해제'). */
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cx('flex flex-col items-center justify-center gap-inline p-section text-center', className)}>
      {Icon ? <Icon size={28} strokeWidth={1.25} className="text-icon-default" aria-hidden /> : null}
      <p className="text-body-strong font-medium">{title}</p>
      {description ? <p className="max-w-[360px] text-body-sm text-text-muted">{description}</p> : null}
      {action ? <div className="pt-tight">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  /** What failed ('메일 불러오기 실패'). */
  title: ReactNode;
  /** The failure; its cause phrase shows under the title ('연결 실패', 'AI 키 오류'). */
  error?: unknown;
  onRetry?: () => void;
  /** One row (inside lists and panels) instead of a centered block. */
  inline?: boolean;
  className?: string;
}

export function ErrorState({ title, error, onRetry, inline = false, className }: ErrorStateProps) {
  const { t } = useT();
  const cause = error !== undefined ? t(errorKey(error)) : null;
  const retry = onRetry ? (
    <Button size="sm" onClick={onRetry}>
      {t('common.retry')}
    </Button>
  ) : null;
  if (inline) {
    return (
      <div role="alert" className={cx('flex flex-wrap items-center gap-inline text-body-sm', className)}>
        <span>{title}</span>
        {cause ? <span className="text-text-muted">· {cause}</span> : null}
        {retry}
      </div>
    );
  }
  return (
    <div role="alert" className={cx('flex flex-col items-center justify-center gap-inline p-section text-center', className)}>
      <p className="text-body-strong font-medium">{title}</p>
      {cause ? <p className="text-body-sm text-text-muted">{cause}</p> : null}
      {retry ? <div className="pt-tight">{retry}</div> : null}
    </div>
  );
}

/** Grey placeholder block while data is not known yet. Wrap the area in aria-busy. */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cx('block rounded-control bg-bg-sidebar motion-safe:animate-pulse', className)} />;
}
