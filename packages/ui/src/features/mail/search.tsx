import { useState, type FormEvent } from 'react';
import { ListFilter } from 'lucide-react';
import { SAVED_FILTER_LIMITS, type SavedFilter } from '@email-blast/api';
import { Button, Checkbox, Dialog, Field, Input, Popover, Select, cx } from '../../components/ui';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';
import { useMailMeta } from './mailbox';
import { conditionCount, type SearchFilters } from './filters';

export const SAVED_FILTERS_MAX = SAVED_FILTER_LIMITS.count;
const NAME_MAX = SAVED_FILTER_LIMITS.name;

/** Filter button with the number of conditions in effect (the same count as the line under the chips), and the panel. */
export function SearchPanel({ value, onApply }: { value: SearchFilters; onApply: (s: SearchFilters) => void }) {
  const { t } = useT();
  const n = conditionCount(value);
  return (
    <Popover
      label={t('mail.search.title')}
      align="end"
      width="w-[320px]"
      trigger={(p) => (
        <button
          {...p}
          type="button"
          title={t('mail.list.filters')}
          className={cx(
            'inline-flex h-7 shrink-0 items-center gap-tight rounded-control px-tight text-label font-medium text-icon-default hover:bg-bg-subtle',
            n > 0 && 'bg-bg-selected text-accent-hover',
          )}
        >
          <ListFilter size={18} strokeWidth={1.5} aria-hidden />
          <span className={n > 0 ? undefined : 'sr-only'}>{n > 0 ? t('mail.search.count', { n }) : t('mail.list.filters')}</span>
        </button>
      )}
    >
      {(close) => (
        <PanelForm
          value={value}
          onApply={(s) => {
            onApply(s);
            close();
          }}
        />
      )}
    </Popover>
  );
}

function PanelForm({ value, onApply }: { value: SearchFilters; onApply: (s: SearchFilters) => void }) {
  const { t } = useT();
  const { labels } = useMailMeta();
  const [s, setS] = useState(value);
  const set = (patch: Partial<SearchFilters>) => setS((x) => ({ ...x, ...patch }));
  const badRange = Boolean(s.since && s.until && s.since > s.until);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!badRange) onApply(s);
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-control">
      <span className="text-label font-semibold">{t('mail.search.title')}</span>
      <Field label={t('mail.search.from')}>
        <Input size="sm" value={s.from} maxLength={200} onChange={(e) => set({ from: e.target.value })} placeholder={t('mail.search.fromPlaceholder')} />
      </Field>
      <div role="group" aria-label={t('mail.search.period')} className="flex flex-col gap-tight">
        <span className="text-label font-medium">{t('mail.search.period')}</span>
        <div className="flex items-center gap-tight">
          <Input size="sm" type="date" value={s.since} max={s.until || undefined} onChange={(e) => set({ since: e.target.value })} aria-label={t('mail.search.since')} invalid={badRange} className="flex-1" />
          <span className="text-caption text-text-muted">~</span>
          <Input size="sm" type="date" value={s.until} min={s.since || undefined} onChange={(e) => set({ until: e.target.value })} aria-label={t('mail.search.until')} invalid={badRange} className="flex-1" />
        </div>
        {badRange ? (
          <p role="alert" className="text-caption text-status-error">
            {t('mail.search.periodInvalid')}
          </p>
        ) : null}
      </div>
      <Field label={t('mail.search.label')}>
        <Select size="sm" value={s.labelId ?? ''} onChange={(e) => set({ labelId: e.target.value || null })} disabled={!labels.data?.length}>
          <option value="">{labels.data?.length ? t('mail.search.labelAny') : t('mail.label.none')}</option>
          {(labels.data ?? []).map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="flex flex-col gap-tight">
        <Checkbox label={t('mail.search.attachments')} checked={s.attachments} onChange={(attachments) => set({ attachments })} />
        <Checkbox label={t('mail.search.authFailed')} checked={s.authFailed} onChange={(authFailed) => set({ authFailed })} />
      </div>
      <div className="flex justify-end gap-inline border-t border-border-default pt-control">
        <Button size="sm" variant="ghost" onClick={() => setS({ ...s, from: '', since: '', until: '', labelId: null, attachments: false, authFailed: false })}>
          {t('mail.search.reset')}
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={badRange}>
          {t('mail.search.apply')}
        </Button>
      </div>
    </form>
  );
}

const newId = () => `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Name the current conditions and add them to settings.mail.savedFilters. */
export function SaveFilterDialog({ open, onClose, query, onSaved }: { open: boolean; onClose: () => void; query: SavedFilter['query']; onSaved: (f: SavedFilter) => void }) {
  const { t } = useT();
  const { updateSavedFilters } = useMailMeta();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [full, setFull] = useState(false);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError(null);
    setFull(false);
    const filter: SavedFilter = { id: newId(), name: n, query };
    let tooMany = false;
    try {
      await updateSavedFilters((list) => {
        if (list.length >= SAVED_FILTERS_MAX) {
          tooMany = true;
          return list;
        }
        return [...list, filter];
      });
      if (tooMany) setFull(true);
      else {
        onSaved(filter);
        setName('');
        onClose();
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={t('mail.saved.saveTitle')}
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => save()} loading={busy} disabled={!name.trim()}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form onSubmit={save} className="flex flex-col gap-control">
        <Field
          label={t('mail.saved.name')}
          error={full ? t('mail.saved.full', { max: SAVED_FILTERS_MAX }) : error ? `${t('mail.saved.saveFailed')} · ${t(errorKey(error))}` : undefined}
        >
          <Input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder={t('mail.saved.namePlaceholder')} autoFocus />
        </Field>
      </form>
    </Dialog>
  );
}
