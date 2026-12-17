import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { LucideIcon } from 'lucide-react';
import { count as formatCount } from '../lib/format';
import { useT } from '../lib/i18n';
import { cx } from './ui';

export interface NavItemProps {
  to: string;
  icon: LucideIcon;
  label: string;
  /** Count after the label (hidden when 0). */
  count?: number | string;
  /** Unread counts that need attention read darker. */
  countStrong?: boolean;
  selected?: boolean;
  /** Extra element after the label (a badge). */
  trailing?: ReactNode;
}

/** Sidebar row. */
export function NavItem({ to, icon: Icon, label, count, countStrong, selected, trailing }: NavItemProps) {
  const { lang } = useT();
  const shown = typeof count === 'number' ? (count > 0 ? formatCount(count, lang) : null) : count || null;
  return (
    <Link
      to={to}
      aria-current={selected ? 'page' : undefined}
      className={cx('flex h-7 w-full items-center gap-inline rounded-control px-inline text-label font-medium', selected ? 'bg-bg-selected' : 'hover:bg-bg-default/60')}
    >
      <Icon size={18} strokeWidth={1.5} className={selected ? 'text-accent-default' : 'text-icon-default'} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {shown ? <span className={cx('text-badge font-semibold', countStrong ? 'text-text-primary' : 'text-text-muted')}>{shown}</span> : null}
      {trailing}
    </Link>
  );
}

export function NavSection({ label, className, children }: { label?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cx('flex flex-col gap-hair', className)}>
      {label ? <div className="px-inline pb-hair text-caption text-text-muted">{label}</div> : null}
      {children}
    </div>
  );
}
