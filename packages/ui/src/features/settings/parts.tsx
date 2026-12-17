import { useEffect, useState, type ReactNode } from 'react';
import { Check, CircleAlert, CircleCheck, Copy, TriangleAlert } from 'lucide-react';
import { Button, cx, useToast } from '../../components/ui';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import type { SectionForm } from './form';

/** A button beside Field controls in one row: an empty label line keeps it level with the inputs. */
export function FieldAction({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-tight">
      <span aria-hidden className="text-label">&nbsp;</span>
      {children}
    </div>
  );
}

/** A settings section: sticky title row (with the section's save buttons), then its content. */
export function SectionFrame({ title, description, actions, children }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="sticky top-0 z-10 flex min-h-[57px] items-center gap-control border-b border-border-default bg-bg-default py-control">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="text-heading-2 font-semibold">{title}</h2>
          {description ? <p className="text-caption text-text-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-inline">{actions}</div> : null}
      </div>
      <div className="flex flex-col gap-section py-section">{children}</div>
    </section>
  );
}

/** Revert + Save for a section form, with "저장됨" after a save and the cause after a failure. */
export function SaveBar<T>({ form }: { form: SectionForm<T> }) {
  const { t } = useT();
  return (
    <>
      {form.error ? (
        <span role="alert" className="text-caption text-status-error">
          {t('settings.save.failed')} · {t(errorKey(form.error))}
        </span>
      ) : form.saved && !form.dirty ? (
        <span role="status" className="flex items-center gap-tight text-caption text-status-success">
          <Check size={14} strokeWidth={2} aria-hidden />
          {t('settings.save.saved')}
        </span>
      ) : form.dirty ? (
        <span className="text-caption text-text-muted">{t('settings.save.dirty')}</span>
      ) : null}
      {form.dirty ? (
        <Button size="sm" onClick={form.reset} disabled={form.saving}>
          {t('settings.save.revert')}
        </Button>
      ) : null}
      <Button variant="primary" size="sm" onClick={() => void form.submit()} loading={form.saving} disabled={!form.dirty}>
        {t('common.save')}
      </Button>
    </>
  );
}

/** Bordered group inside a section. */
export function Card({ title, description, status, actions, className, children }: { title?: ReactNode; description?: ReactNode; status?: ReactNode; actions?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <div className={cx('flex flex-col gap-block rounded-card border border-border-default p-block', className)}>
      {title || actions || status ? (
        <div className="flex items-start gap-control">
          <div className="flex min-w-0 flex-1 flex-col gap-hair">
            {title ? (
              <h3 className="flex flex-wrap items-center gap-inline text-body-strong font-semibold">
                {title}
                {status}
              </h3>
            ) : null}
            {description ? <p className="text-caption text-text-muted">{description}</p> : null}
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-inline">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}

const LINE_TONE = {
  success: { cls: 'text-status-success', icon: CircleCheck },
  warning: { cls: 'text-status-warning', icon: TriangleAlert },
  error: { cls: 'text-status-error', icon: CircleAlert },
  muted: { cls: 'text-text-muted', icon: null },
} as const;

/** One status line ('연결 완료 · example.com', '권한 부족 · …') with an optional fix button after it. */
export function StatusLine({ tone, children, action, className }: { tone: keyof typeof LINE_TONE; children: ReactNode; action?: ReactNode; className?: string }) {
  const { cls, icon: Icon } = LINE_TONE[tone];
  return (
    <div role={tone === 'error' ? 'alert' : undefined} className={cx('flex flex-wrap items-center gap-x-inline gap-y-tight text-body-sm', className)}>
      <span className={cx('flex min-w-0 items-start gap-inline', cls)}>
        {Icon ? <Icon size={16} strokeWidth={1.75} className="mt-[2px] shrink-0" aria-hidden /> : null}
        <span className="min-w-0">{children}</span>
      </span>
      {action}
    </div>
  );
}

/** Copies text to the clipboard; the label turns into "복사됨" for a moment. */
export function CopyButton({ text, label, size = 'sm' }: { text: string; label?: string; size?: 'sm' | 'md' }) {
  const { t } = useT();
  const toast = useToast();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const h = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(h);
  }, [done]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
    } catch {
      toast({ tone: 'error', message: t('settings.copy.failed') });
    }
  };
  return (
    <Button size={size} icon={done ? Check : Copy} onClick={() => void copy()}>
      {done ? t('settings.copy.done') : (label ?? t('settings.copy.label'))}
    </Button>
  );
}

/** Text the person copies elsewhere (token, URL, path): monospace, wraps anywhere, selectable. */
export function CodeValue({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cx('block rounded-control bg-bg-subtle px-control py-inline font-code text-caption break-all select-all', className)}>{children}</code>;
}

/** A row of label and value (connection details). */
export function Facts({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-block gap-y-tight text-body-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-text-muted">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A section's fields: Enter in a one-line field saves (textareas keep Enter for new lines). */
export function FormBody({ onSubmit, className, children }: { onSubmit: () => void; className?: string; children: ReactNode }) {
  return (
    <form
      noValidate
      className={cx('flex flex-col gap-block', className)}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'checkbox') {
          e.preventDefault();
          onSubmit();
        }
      }}
    >
      {children}
    </form>
  );
}

/** A connection's last check failed: its alert title (a code this screen does not know reads as a failed check). */
export function ConnectionAlert({ alert }: { alert: string | null }) {
  const { tAny } = useT();
  if (!alert) return null;
  return <StatusLine tone="error">{tAny(`alert.${alert}.title`, 'settings.conn.checkFailed')}</StatusLine>;
}
