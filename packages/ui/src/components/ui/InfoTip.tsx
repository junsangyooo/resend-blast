import { useId, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { cx } from './cx';

export interface InfoTipProps {
  /** Accessible name of the (i) button ('기존 라우팅 규칙 설명'). */
  label: string;
  /** One or two short lines: what it is, then '예: …'. */
  children: ReactNode;
  side?: 'bottom' | 'top';
  align?: 'start' | 'center' | 'end';
  className?: string;
}

/**
 * The (i) next to an unfamiliar term: shows on hover and keyboard focus, Escape hides it. The text is also the
 * button's description, so screen readers read it without opening anything.
 */
export function InfoTip({ label, children, side = 'bottom', align = 'center', className }: InfoTipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className={cx('relative inline-flex align-middle', className)} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        aria-label={label}
        aria-describedby={id}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        className="inline-flex size-[18px] items-center justify-center rounded-pill text-icon-default hover:text-text-primary"
      >
        <Info size={14} strokeWidth={1.75} aria-hidden />
      </button>
      <span
        id={id}
        role="tooltip"
        className={cx(
          'pointer-events-none absolute z-20 w-max max-w-[300px] rounded-control bg-bg-inverse px-control py-inline text-caption whitespace-pre-line text-text-inverse shadow-overlay',
          side === 'bottom' ? 'top-full mt-tight' : 'bottom-full mb-tight',
          align === 'start' ? 'left-0' : align === 'end' ? 'right-0' : 'left-1/2 -translate-x-1/2',
          open ? 'block' : 'hidden',
        )}
      >
        {children}
      </span>
    </span>
  );
}
