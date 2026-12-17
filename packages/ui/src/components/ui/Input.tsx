import type { ComponentPropsWithRef } from 'react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { cx } from './cx';
import { useFieldControl } from './Field';

/** Box shared by text controls: border, focus ring, invalid and disabled states. */
const BOX =
  'rounded-control border border-border-default text-body focus-within:border-accent-default focus-within:ring-2 focus-within:ring-focus-ring/20 has-[[aria-invalid=true]]:border-status-error has-[:disabled]:bg-bg-subtle has-[:disabled]:text-text-muted';
const CONTROL = 'min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-muted';

export interface InputProps extends Omit<ComponentPropsWithRef<'input'>, 'size'> {
  invalid?: boolean;
  /** Leading icon (search fields). */
  icon?: LucideIcon;
  size?: 'sm' | 'md';
  /** Grey fill (search fields in headers). */
  subtle?: boolean;
}

export function Input({ invalid, icon: Icon, size = 'md', subtle = false, className, id, required, 'aria-describedby': describedBy, ...rest }: InputProps) {
  const control = useFieldControl({ id, invalid, required, 'aria-describedby': describedBy });
  return (
    <div data-control-box className={cx('flex items-center gap-inline px-control', size === 'sm' ? 'h-8' : 'h-[38px]', BOX, subtle ? 'bg-bg-subtle' : 'bg-bg-default', className)}>
      {Icon ? <Icon size={16} strokeWidth={1.75} className="shrink-0 text-icon-default" aria-hidden /> : null}
      <input {...control} className={cx(CONTROL, 'h-full')} {...rest} />
    </div>
  );
}

export interface TextareaProps extends ComponentPropsWithRef<'textarea'> {
  invalid?: boolean;
}

export function Textarea({ invalid, className, id, required, rows = 4, 'aria-describedby': describedBy, ...rest }: TextareaProps) {
  const control = useFieldControl({ id, invalid, required, 'aria-describedby': describedBy });
  return (
    <div data-control-box className={cx('flex bg-bg-default px-control py-inline', BOX, className)}>
      <textarea {...control} rows={rows} className={cx(CONTROL, 'resize-y')} {...rest} />
    </div>
  );
}

export interface SelectProps extends Omit<ComponentPropsWithRef<'select'>, 'size'> {
  invalid?: boolean;
  size?: 'sm' | 'md';
}

/** Native select (keyboard, screen readers and long lists behave as the OS does). Options go in children. */
export function Select({ invalid, size = 'md', className, id, required, 'aria-describedby': describedBy, children, ...rest }: SelectProps) {
  const control = useFieldControl({ id, invalid, required, 'aria-describedby': describedBy });
  return (
    <div data-control-box className={cx('relative flex items-center bg-bg-default', size === 'sm' ? 'h-8' : 'h-[38px]', BOX, className)}>
      <select {...control} className={cx(CONTROL, 'h-full appearance-none pl-control pr-8')} {...rest}>
        {children}
      </select>
      <ChevronDown size={16} strokeWidth={1.75} className="pointer-events-none absolute right-control text-icon-default" aria-hidden />
    </div>
  );
}
