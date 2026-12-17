import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cx } from './cx';

export interface MenuItem {
  id: string;
  label: ReactNode;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** Spread onto the trigger element (Button / IconButton accept all of them). */
export interface MenuTriggerProps {
  ref: Ref<HTMLButtonElement>;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
  'aria-controls': string;
}

export interface MenuProps {
  trigger: (props: MenuTriggerProps) => ReactNode;
  items: MenuItem[];
  align?: 'start' | 'end';
  /** Opens upward (triggers at the bottom of the window). */
  side?: 'bottom' | 'top';
  className?: string;
}

/** Dropdown menu: ↑/↓ move, Enter selects, Escape/Tab/outside click close and focus returns to the trigger. */
export function Menu({ trigger, items, align = 'start', side = 'bottom', className }: MenuProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const firstFocus = useRef<'first' | 'last'>('first');

  const menuItems = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);

  useEffect(() => {
    if (!open) return;
    const els = menuItems();
    (firstFocus.current === 'last' ? els[els.length - 1] : els[0])?.focus();
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      firstFocus.current = e.key === 'ArrowUp' ? 'last' : 'first';
      setOpen(true);
    }
  };

  const onListKey = (e: KeyboardEvent) => {
    const els = menuItems();
    const at = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      els[(at + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      (e.key === 'Home' ? els[0] : els[els.length - 1])?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  return (
    <div ref={root} className={cx('relative', className)}>
      {trigger({
        ref: button,
        onClick: () => {
          firstFocus.current = 'first';
          setOpen((o) => !o);
        },
        onKeyDown: onTriggerKey,
        'aria-haspopup': 'menu',
        'aria-expanded': open,
        'aria-controls': id,
      })}
      {open ? (
        <div
          ref={list}
          id={id}
          role="menu"
          onKeyDown={onListKey}
          className={cx(
            'absolute z-40 flex min-w-[180px] flex-col rounded-card border border-border-default bg-bg-default p-tight shadow-overlay',
            align === 'end' ? 'right-0' : 'left-0',
            side === 'top' ? 'bottom-full mb-tight' : 'top-full mt-tight',
          )}
        >
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                onClick={() => {
                  close(true);
                  item.onSelect();
                }}
                className={cx(
                  'flex h-8 items-center gap-inline rounded-control px-inline text-left text-label font-medium hover:bg-bg-subtle focus:bg-bg-subtle disabled:opacity-50',
                  item.danger && 'text-status-error',
                )}
              >
                {Icon ? <Icon size={16} strokeWidth={1.75} aria-hidden className={item.danger ? undefined : 'text-icon-default'} /> : null}
                {item.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
