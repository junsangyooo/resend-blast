import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from './cx';

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'error';

const TONE: Record<Tone, string> = {
  neutral: 'border-border-default bg-bg-subtle text-text-muted',
  accent: 'border-accent-default/30 bg-bg-selected text-accent-hover',
  success: 'border-status-success/40 text-status-success',
  warning: 'border-status-warning/40 bg-bg-warning text-status-warning',
  error: 'border-status-error text-status-error',
};

/** Small status tag ('발송 답장', '인증 실패'). */
export function Badge({ tone = 'neutral', className, children }: { tone?: Tone; className?: string; children: ReactNode }) {
  return (
    <span className={cx('inline-flex shrink-0 items-center truncate rounded-control border px-inline text-badge font-semibold', TONE[tone], className)}>
      {children}
    </span>
  );
}

export interface ChipProps {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  icon?: LucideIcon;
  className?: string;
  children: ReactNode;
}

/** Toggle filter chip (aria-pressed). */
export function Chip({ pressed, onPressedChange, icon: Icon, className, children }: ChipProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cx(
        'inline-flex h-[30px] shrink-0 items-center gap-tight rounded-pill border px-control text-label font-medium',
        pressed ? 'border-accent-default bg-bg-selected text-accent-hover' : 'border-border-default hover:bg-bg-subtle',
        className,
      )}
    >
      {Icon ? <Icon size={14} strokeWidth={1.75} aria-hidden /> : null}
      {children}
    </button>
  );
}
