import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { cx } from './cx';

/** Spread onto the trigger element (Button / IconButton accept all of them). */
export interface PopoverTriggerProps {
  ref: Ref<HTMLButtonElement>;
  onClick: () => void;
  'aria-haspopup': 'dialog';
  'aria-expanded': boolean;
  'aria-controls': string;
}

export interface PopoverProps {
  trigger: (props: PopoverTriggerProps) => ReactNode;
  /** Panel content; `close` returns focus to the trigger. */
  children: (close: () => void) => ReactNode;
  /** Accessible name of the panel. */
  label: string;
  align?: 'start' | 'end';
  side?: 'bottom' | 'top';
  /** Panel width class (default 280px). */
  width?: string;
  /** Root classes. The root is `relative` (the panel's anchor) unless these set a position (`absolute` …). */
  className?: string;
}

/** A position utility in the caller's classes: the root then takes that one instead of `relative`. */
const POSITIONED = /(^|\s)(static|fixed|absolute|relative|sticky)(\s|$)/;

/**
 * Non-modal panel under a trigger (pickers, filter forms). Focus moves into the panel; Escape and an outside
 * click close it and focus returns to the trigger. Tab stays free (it is not a modal dialog).
 */
export function Popover({ trigger, children, label, align = 'start', side = 'bottom', width = 'w-[280px]', className }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const first = panel.current?.querySelector<HTMLElement>('[data-autofocus], input, select, textarea, button, [href]');
    first?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <div ref={root} className={cx(!POSITIONED.test(className ?? '') && 'relative', className)}>
      {trigger({ ref: button, onClick: () => setOpen((o) => !o), 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': id })}
      {open ? (
        <div
          ref={panel}
          id={id}
          role="dialog"
          aria-label={label}
          onKeyDown={onKey}
          className={cx(
            'absolute z-40 flex max-w-[calc(100vw-32px)] flex-col rounded-card border border-border-default bg-bg-default p-control shadow-overlay',
            width,
            align === 'end' ? 'right-0' : 'left-0',
            side === 'top' ? 'bottom-full mb-tight' : 'top-full mt-tight',
          )}
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
