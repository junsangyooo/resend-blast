import { useId, type ReactNode } from 'react';
import { cx } from './cx';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label next to the switch. */
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Switch({ checked, onChange, label, description, disabled, className }: SwitchProps) {
  const id = useId();
  return (
    <div className={cx('flex items-start justify-between gap-block', disabled && 'opacity-60', className)}>
      <span className="flex flex-col">
        <span id={`${id}-label`} className="text-body-sm">
          {label}
        </span>
        {description ? (
          <span id={`${id}-desc`} className="text-caption text-text-muted">
            {description}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={description ? `${id}-desc` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx('relative mt-[2px] h-[18px] w-8 shrink-0 rounded-pill', checked ? 'bg-accent-default' : 'bg-border-default')}
      >
        <span
          aria-hidden
          className={cx('absolute top-[2px] left-[2px] size-[14px] rounded-pill bg-bg-default motion-safe:transition-transform', checked && 'translate-x-[14px]')}
        />
      </button>
    </div>
  );
}
