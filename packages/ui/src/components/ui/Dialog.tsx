import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { useT } from '../../lib/i18n';
import { cx } from './cx';
import { IconButton } from './IconButton';
import { focusables } from './focus';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Buttons row (right-aligned). */
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** Focused on open; otherwise the first focusable element. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** false while work is running: Escape, the scrim and × do nothing. */
  dismissible?: boolean;
  children?: ReactNode;
}

const WIDTH = { sm: 'w-[400px]', md: 'w-[520px]', lg: 'w-[720px]' };

/**
 * Modal on the native <dialog> (top layer, background inert). Tab wraps inside, Escape and the scrim close,
 * focus returns to the element that opened it.
 */
export function Dialog({ open, onClose, title, description, footer, size = 'md', initialFocus, dismissible = true, children }: DialogProps) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    const dlg = ref.current;
    if (!open || !dlg) return;
    const opener = document.activeElement as HTMLElement | null;
    dlg.showModal();
    (initialFocus?.current ?? (panel.current ? focusables(panel.current)[0] : null) ?? panel.current)?.focus();
    return () => {
      dlg.close();
      opener?.focus?.();
    };
  }, [open]); // focus moves once, when the dialog opens

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab' && panel.current) {
      const items = focusables(panel.current);
      if (!items.length) return e.preventDefault();
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-desc` : undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget && dismissible) onClose();
      }}
      className="fixed inset-0 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center bg-bg-scrim p-section backdrop:bg-transparent"
    >
      <div ref={panel} tabIndex={-1} className={cx('flex max-h-full max-w-full flex-col rounded-card bg-bg-default shadow-overlay outline-none', WIDTH[size])}>
        <div className="flex items-start gap-control px-section pt-section pb-block">
          <div className="flex min-w-0 flex-1 flex-col gap-tight">
            <h2 id={`${id}-title`} className="text-heading-2 font-semibold">
              {title}
            </h2>
            {description ? (
              <p id={`${id}-desc`} className="text-body-sm text-text-muted">
                {description}
              </p>
            ) : null}
          </div>
          <IconButton icon={X} label={t('common.close')} size="sm" onClick={() => dismissible && onClose()} disabled={!dismissible} />
        </div>
        {children ? <div className="min-h-0 overflow-y-auto px-section pb-block">{children}</div> : null}
        {footer ? <div className="flex justify-end gap-inline border-t border-border-default px-section py-block">{footer}</div> : null}
      </div>
    </dialog>
  );
}
