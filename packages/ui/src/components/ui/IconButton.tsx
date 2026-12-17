import type { ComponentPropsWithRef } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from './cx';

export interface IconButtonProps extends Omit<ComponentPropsWithRef<'button'>, 'children'> {
  icon: LucideIcon;
  /** Accessible name, also shown as the tooltip. */
  label: string;
  size?: 'sm' | 'md';
  variant?: 'ghost' | 'secondary';
}

export function IconButton({ icon: Icon, label, size = 'md', variant = 'ghost', className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-control text-icon-default enabled:hover:bg-bg-subtle disabled:opacity-50 aria-pressed:bg-bg-selected aria-pressed:text-accent-default',
        size === 'sm' ? 'size-7' : 'size-8',
        variant === 'secondary' && 'border border-border-default bg-bg-default',
        className,
      )}
      {...rest}
    >
      <Icon size={18} strokeWidth={1.5} aria-hidden />
    </button>
  );
}
