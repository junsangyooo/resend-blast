import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { useT } from '../../lib/i18n';
import { cx } from './cx';

export interface PageHeaderProps {
  title: ReactNode;
  /** Muted text after the title ('수신 주소 전체', '1,204명'). */
  subtitle?: ReactNode;
  /** Buttons on the right. */
  actions?: ReactNode;
  /** Back link (detail screens). */
  back?: { to: string; label?: string };
  className?: string;
}

/** Screen title row. The title is the screen's h1. */
export function PageHeader({ title, subtitle, actions, back, className }: PageHeaderProps) {
  const { t } = useT();
  return (
    <header className={cx('flex min-h-[61px] shrink-0 items-center gap-control border-b border-border-default px-section py-control', className)}>
      {back ? (
        <Link to={back.to} aria-label={back.label ?? t('common.back')} title={back.label ?? t('common.back')} className="rounded-control p-tight text-icon-default hover:bg-bg-subtle">
          <ArrowLeft size={18} strokeWidth={1.5} aria-hidden />
        </Link>
      ) : null}
      <h1 className="flex min-w-0 flex-1 items-baseline gap-inline">
        <span className="truncate text-heading-1 font-semibold">{title}</span>
        {subtitle ? <span className="truncate text-caption text-text-muted">{subtitle}</span> : null}
      </h1>
      {actions ? <div className="flex shrink-0 items-center gap-inline">{actions}</div> : null}
    </header>
  );
}
