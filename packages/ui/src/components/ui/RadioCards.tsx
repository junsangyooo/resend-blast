import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from './cx';

export interface RadioCardItem<T extends string> {
  value: T;
  title: ReactNode;
  /** Muted line(s) under the title; `\n` breaks the line. */
  description?: ReactNode;
  /** Shown but not choosable: arrow keys skip it. */
  disabled?: boolean;
  /** A warning line after the description (why it is disabled). */
  note?: ReactNode;
}

export interface RadioCardsProps<T extends string> {
  /** Accessible name of the group. */
  label: string;
  items: RadioCardItem<T>[];
  /** null = nothing chosen yet (Tab then reaches the first choosable card). */
  value: T | null;
  onChange: (value: T) => void;
  /** The whole group is busy: nothing can change. */
  disabled?: boolean;
  /** sm: compact choices inside a card; md: choice cards. */
  size?: 'sm' | 'md';
  className?: string;
}

const NEXT = new Set(['ArrowRight', 'ArrowDown']);
const PREV = new Set(['ArrowLeft', 'ArrowUp']);

/** The card an arrow, Home or End key moves to from `from` (disabled cards are skipped; wraps around). */
export function radioTarget<T extends string>(items: readonly { value: T; disabled?: boolean }[], from: T | null, key: string): T | null {
  const open = items.filter((i) => !i.disabled);
  if (!open.length) return null;
  const at = open.findIndex((i) => i.value === from);
  if (NEXT.has(key)) return open[at < 0 ? 0 : (at + 1) % open.length].value;
  if (PREV.has(key)) return open[at < 0 ? open.length - 1 : (at - 1 + open.length) % open.length].value;
  if (key === 'Home') return open[0].value;
  if (key === 'End') return open[open.length - 1].value;
  return null;
}

/**
 * One choice of several, as cards (WAI-ARIA radio group with a roving tab stop): Tab reaches the checked card,
 * or the first choosable one; arrow keys move and select, skipping disabled cards; Home/End jump; Space or
 * Enter selects the focused card.
 */
export function RadioCards<T extends string>({ label, items, value, onChange, disabled = false, size = 'md', className }: RadioCardsProps<T>) {
  const group = useRef<HTMLDivElement>(null);
  const open = items.filter((i) => !i.disabled);
  const tabStop = open.some((i) => i.value === value) ? value : (open[0]?.value ?? null);
  const sm = size === 'sm';

  const onKeyDown = (e: KeyboardEvent) => {
    if (disabled) return;
    const focused = items.find((i) => i.value === (e.target as HTMLElement).closest<HTMLElement>('[data-radio]')?.dataset.radio)?.value ?? value;
    const to = radioTarget(items, focused, e.key);
    if (to === null) return;
    e.preventDefault();
    if (to !== value) onChange(to);
    [...(group.current?.querySelectorAll<HTMLElement>('[data-radio]') ?? [])].find((el) => el.dataset.radio === to)?.focus();
  };

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onKeyDown={onKeyDown}
      className={cx('grid', sm ? 'gap-inline' : 'gap-control', className)}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map((item) => {
        const on = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="radio"
            data-radio={item.value}
            aria-checked={on}
            aria-disabled={item.disabled || undefined}
            disabled={disabled}
            tabIndex={item.value === tabStop ? 0 : -1}
            onClick={() => !item.disabled && !on && onChange(item.value)}
            className={cx(
              'flex flex-col items-start border text-left',
              sm ? 'gap-hair rounded-control px-control py-inline' : 'gap-tight rounded-card p-block',
              on ? 'border-accent-default bg-bg-selected' : 'border-border-default',
              item.disabled ? 'cursor-not-allowed opacity-60' : !on && 'not-disabled:hover:bg-bg-subtle',
            )}
          >
            <span className={sm ? 'text-label font-medium' : 'text-body-strong font-semibold'}>{item.title}</span>
            {item.description ? <span className="text-caption whitespace-pre-line text-text-muted">{item.description}</span> : null}
            {item.note ? <span className="text-caption text-status-warning">{item.note}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
