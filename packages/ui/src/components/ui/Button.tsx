import type { ComponentPropsWithRef } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from './cx';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-accent-default text-text-inverse not-disabled:hover:bg-accent-hover',
  secondary: 'border border-border-default bg-bg-default text-text-primary not-disabled:hover:bg-bg-subtle',
  ghost: 'text-text-primary not-disabled:hover:bg-bg-subtle',
  danger: 'bg-status-error text-text-inverse not-disabled:hover:bg-status-error/90',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'h-7 px-inline',
  md: 'h-8 px-control',
  lg: 'h-[38px] px-block',
};

const BASE = 'inline-flex shrink-0 items-center justify-center gap-tight whitespace-nowrap rounded-control text-label font-medium disabled:opacity-60';

/** Button look for links (`<Link className={buttonClasses('primary', 'sm')}>`). */
export function buttonClasses(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md'): string {
  return cx(BASE, VARIANT[variant], SIZE[size]);
}

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon. */
  icon?: LucideIcon;
  /** Shows a spinner, disables the button and sets aria-busy. */
  loading?: boolean;
}

export function Button({ variant = 'secondary', size = 'md', icon: Icon, loading = false, disabled, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(buttonClasses(variant, size), className)}
      {...rest}
    >
      {loading ? <Spinner /> : Icon ? <Icon size={16} strokeWidth={1.75} aria-hidden /> : null}
      {children}
    </button>
  );
}
