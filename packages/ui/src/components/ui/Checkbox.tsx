import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from './cx';

export interface CheckboxProps extends Omit<ComponentPropsWithRef<'input'>, 'type' | 'onChange' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
  onChange?: (checked: boolean) => void;
}

export function Checkbox({ label, description, onChange, className, id, disabled, ...rest }: CheckboxProps) {
  const own = useId();
  const inputId = id ?? own;
  const descId = description ? `${inputId}-desc` : undefined;
  return (
    <div className={cx('flex items-start gap-inline', disabled && 'opacity-60', className)}>
      <input
        id={inputId}
        type="checkbox"
        disabled={disabled}
        aria-describedby={descId}
        onChange={(e) => onChange?.(e.target.checked)}
        className="mt-[3px] size-4 shrink-0 accent-accent-default"
        {...rest}
      />
      <span className="flex flex-col">
        <label htmlFor={inputId} className="text-body-sm">
          {label}
        </label>
        {description ? (
          <span id={descId} className="text-caption text-text-muted">
            {description}
          </span>
        ) : null}
      </span>
    </div>
  );
}
