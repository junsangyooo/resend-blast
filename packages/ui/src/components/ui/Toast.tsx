import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { useT } from '../../lib/i18n';
import { cx } from './cx';

export interface ToastInput {
  message: string;
  tone?: 'neutral' | 'success' | 'error';
  action?: { label: string; onClick: () => void };
  /** ms before it hides; errors stay twice as long. */
  duration?: number;
}

interface ToastItem extends ToastInput {
  id: number;
}

const Ctx = createContext<(t: ToastInput) => void>(() => undefined);

/** `const toast = useToast(); toast({ message, tone: 'error' })`. */
export function useToast() {
  return useContext(Ctx);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const dismiss = useCallback((id: number) => setItems((list) => list.filter((x) => x.id !== id)), []);
  const show = useCallback((t: ToastInput) => {
    const id = ++next.current;
    setItems((list) => [...list.slice(-2), { ...t, id }]);
  }, []);
  const value = useMemo(() => show, [show]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-section z-50 flex flex-col items-center gap-inline">
        {items.map((item) => (
          <Toast key={item.id} item={item} onDismiss={() => dismiss(item.id)} />
        ))}
      </div>
    </Ctx.Provider>
  );
}

function Toast({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const { t } = useT();
  const [hover, setHover] = useState(false);
  const duration = item.duration ?? (item.tone === 'error' ? 8000 : 4000);
  useEffect(() => {
    if (hover) return;
    const h = setTimeout(onDismiss, duration);
    return () => clearTimeout(h);
  }, [hover, duration, onDismiss]);
  const Icon = item.tone === 'error' ? CircleAlert : item.tone === 'success' ? CircleCheck : null;
  return (
    <div
      role={item.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="pointer-events-auto flex max-w-[520px] items-center gap-control rounded-card bg-bg-inverse py-inline pr-inline pl-block text-body-sm text-text-inverse shadow-overlay"
    >
      {Icon ? <Icon size={16} strokeWidth={1.75} aria-hidden className={cx('shrink-0', item.tone === 'error' ? 'text-status-error-on-inverse' : 'text-status-success-on-inverse')} /> : null}
      <span className="min-w-0 flex-1">{item.message}</span>
      {item.action ? (
        <button
          type="button"
          onClick={() => {
            item.action!.onClick();
            onDismiss();
          }}
          className="shrink-0 rounded-control px-inline py-hair text-label font-medium text-accent-on-inverse hover:bg-text-inverse/10"
        >
          {item.action.label}
        </button>
      ) : null}
      <button type="button" aria-label={t('common.close')} onClick={onDismiss} className="shrink-0 rounded-control p-tight hover:bg-text-inverse/10">
        <X size={14} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  );
}
