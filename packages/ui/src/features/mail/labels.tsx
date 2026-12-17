/** Label chips and the label picker. Labels are made, renamed and deleted in Settings › Labels. */
import { useState, type KeyboardEvent } from 'react';
import { Check, Plus, Tag } from 'lucide-react';
import { LABEL_NAME_MAX, type Label } from '@email-blast/api';
import { Badge, ErrorState, IconButton, Input, Popover, Skeleton, cx, useToast, type Tone } from '../../components/ui';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import { useMailMeta } from './mailbox';

const TONE: Record<Label['color'], Tone> = { gray: 'neutral', accent: 'accent', success: 'success', warning: 'warning', error: 'error' };
const DOT: Record<Label['color'], string> = {
  gray: 'bg-text-muted',
  accent: 'bg-accent-default',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  error: 'bg-status-error',
};

export function LabelDot({ color, className }: { color: Label['color']; className?: string }) {
  return <span aria-hidden className={cx('size-2 shrink-0 rounded-pill', DOT[color], className)} />;
}

/** Chips for a message's labels (ids of deleted labels are skipped). */
export function LabelChips({ ids, className }: { ids: string[]; className?: string }) {
  const { labels } = useMailMeta();
  const byId = new Map((labels.data ?? []).map((l) => [l.id, l]));
  const shown = ids.map((id) => byId.get(id)).filter((l): l is Label => Boolean(l));
  if (!shown.length) return null;
  return (
    <span className={cx('flex min-w-0 flex-wrap items-center gap-tight', className)}>
      {shown.map((l) => (
        <Badge key={l.id} tone={TONE[l.color]} className="max-w-[140px]">
          {l.name}
        </Badge>
      ))}
    </span>
  );
}

interface PickerProps {
  selected: string[];
  /** Saves the message's labels; a failure is shown by the caller. */
  onChange: (labelIds: string[]) => Promise<void>;
  size?: 'sm' | 'md';
  className?: string;
}

/** Label button + panel: check labels on and off, or make a new one and apply it. */
export function LabelPicker({ selected, onChange, size = 'sm', className }: PickerProps) {
  const { t } = useT();
  return (
    <Popover
      label={t('mail.label.pick')}
      align="end"
      className={className}
      trigger={(p) => <IconButton {...p} icon={Tag} label={t('mail.label.pick')} size={size} aria-pressed={selected.length > 0 || undefined} />}
    >
      {() => <PickerPanel selected={selected} onChange={onChange} />}
    </Popover>
  );
}

function PickerPanel({ selected, onChange }: { selected: string[]; onChange: (ids: string[]) => Promise<void> }) {
  const { t } = useT();
  const toast = useToast();
  const { labels } = useMailMeta();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const toggle = async (id: string) => {
    setBusy(id);
    try {
      await onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    const n = name.trim();
    if (!n) return;
    const existing = labels.data?.find((l) => l.name.toLowerCase() === n.toLowerCase());
    if (existing) {
      setName('');
      if (!selected.includes(existing.id)) await toggle(existing.id);
      return;
    }
    setBusy('new');
    try {
      const made = await api.saveLabel({ name: n, color: 'gray' });
      labels.set((list) => [...(list ?? []), made].sort((a, b) => a.name.localeCompare(b.name)));
      setName('');
      await onChange([...selected, made.id]);
    } catch (e) {
      toast({ tone: 'error', message: `${t('mail.label.createFailed')} · ${t(errorKey(e))}` });
    } finally {
      setBusy(null);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void create();
    }
  };

  return (
    <div className="flex flex-col gap-inline">
      <span className="text-caption text-text-muted">{t('mail.label.pick')}</span>
      {labels.data === undefined ? (
        labels.error ? (
          <ErrorState inline title={t('mail.label.loadFailed')} error={labels.error} onRetry={labels.retry} />
        ) : (
          <Skeleton className="h-6 w-full" />
        )
      ) : labels.data.length ? (
        <ul className="flex max-h-56 flex-col overflow-y-auto">
          {labels.data.map((l) => {
            const on = selected.includes(l.id);
            return (
              <li key={l.id}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={busy !== null}
                  onClick={() => toggle(l.id)}
                  className="flex h-8 w-full items-center gap-inline rounded-control px-inline text-left text-label hover:bg-bg-subtle disabled:opacity-60"
                >
                  <span className={cx('flex size-4 shrink-0 items-center justify-center rounded-[4px] border', on ? 'border-accent-default bg-accent-default text-text-inverse' : 'border-border-default')}>
                    {on ? <Check size={12} strokeWidth={2.5} aria-hidden /> : null}
                  </span>
                  <LabelDot color={l.color} />
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <span className="text-body-sm text-text-muted">{t('mail.label.none')}</span>
      )}
      <div className="flex items-center gap-tight border-t border-border-default pt-inline">
        <Input size="sm" value={name} maxLength={LABEL_NAME_MAX} onChange={(e) => setName(e.target.value)} onKeyDown={onKey} placeholder={t('mail.label.newPlaceholder')} aria-label={t('mail.label.new')} className="flex-1" />
        <IconButton icon={Plus} label={t('mail.label.new')} size="sm" onClick={create} disabled={!name.trim() || busy !== null} />
      </div>
    </div>
  );
}
