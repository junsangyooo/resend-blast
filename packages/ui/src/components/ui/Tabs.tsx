import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from './cx';

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  /** Count or badge after the label. */
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  /** Accessible name of the tab list. */
  label: string;
  className?: string;
  /** The selected tab's panel. */
  children?: ReactNode;
}

/** Tab list with roving focus (←/→, Home/End); children render inside the selected tab's panel. */
export function Tabs<T extends string>({ items, value, onChange, label, className, children }: TabsProps<T>) {
  const base = useId();
  const list = useRef<HTMLDivElement>(null);
  const enabled = items.filter((i) => !i.disabled);

  const onKeyDown = (e: KeyboardEvent) => {
    const at = enabled.findIndex((i) => i.id === value);
    const to =
      e.key === 'ArrowRight' ? enabled[(at + 1) % enabled.length] :
      e.key === 'ArrowLeft' ? enabled[(at - 1 + enabled.length) % enabled.length] :
      e.key === 'Home' ? enabled[0] :
      e.key === 'End' ? enabled[enabled.length - 1] : null;
    if (!to) return;
    e.preventDefault();
    onChange(to.id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${to.id}"]`)?.focus();
  };

  return (
    <div className={className}>
      <div ref={list} role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex gap-control border-b border-border-default">
        {items.map((item) => {
          const selected = item.id === value;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              data-tab={item.id}
              id={`${base}-tab-${item.id}`}
              aria-selected={selected}
              aria-controls={`${base}-panel`}
              tabIndex={selected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => onChange(item.id)}
              className={cx(
                '-mb-px flex h-9 items-center gap-tight border-b-2 px-tight text-label font-medium disabled:opacity-50',
                selected ? 'border-accent-default text-text-primary' : 'border-transparent text-text-muted hover:text-text-primary',
              )}
            >
              {item.label}
              {item.badge !== undefined ? <span className="text-badge font-semibold text-text-muted">{item.badge}</span> : null}
            </button>
          );
        })}
      </div>
      {children !== undefined ? (
        <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${value}`} className="pt-block">
          {children}
        </div>
      ) : null}
    </div>
  );
}
