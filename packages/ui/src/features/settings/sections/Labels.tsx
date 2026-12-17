import { useState } from 'react';
import { Tag, Trash2 } from 'lucide-react';
import { LABEL_COLORS, LABEL_NAME_MAX, type Label } from '@email-blast/api';
import { Button, ConfirmDialog, EmptyState, Field, IconButton, Input, Select } from '../../../components/ui';
import { api } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { LabelDot } from '../../mail/labels';
import { useMailMeta } from '../../mail/mailbox';
import { Card, FieldAction, SectionFrame, StatusLine } from '../parts';
import { SectionPending } from './Loading';

export const COLOR_NAME: Record<Label['color'], Key> = {
  gray: 'mail.label.color.gray',
  accent: 'mail.label.color.accent',
  success: 'mail.label.color.success',
  warning: 'mail.label.color.warning',
  error: 'mail.label.color.error',
};

export function labelNameError(name: string, others: Pick<Label, 'name'>[]): Key | null {
  const n = name.trim();
  if (!n) return 'settings.error.required';
  if ([...n].length > LABEL_NAME_MAX) return 'settings.error.tooLong';
  if (others.some((l) => l.name.toLowerCase() === n.toLowerCase())) return 'settings.labels.exists';
  return null;
}

const sortByName = (l: Label[]) => [...l].sort((a, b) => a.name.localeCompare(b.name));

function ColorSelect({ value, onChange, label }: { value: Label['color']; onChange: (c: Label['color']) => void; label: string }) {
  const { t } = useT();
  return (
    <Select size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value as Label['color'])} className="w-[120px]">
      {LABEL_COLORS.map((c) => (
        <option key={c} value={c}>
          {t(COLOR_NAME[c])}
        </option>
      ))}
    </Select>
  );
}

/** 라벨: the labels the mail screens use (one list: the sidebar updates with these edits). */
export function LabelsSection() {
  const { t } = useT();
  const { labels } = useMailMeta();
  const [removing, setRemoving] = useState<Label | null>(null);
  const list = labels.data;

  return (
    <SectionFrame title={t('settings.section.labels')}>
      <NewLabel all={list ?? []} onSaved={(l) => labels.set((prev) => sortByName([...(prev ?? []), l]))} disabled={!list} />
      {!list ? (
        <SectionPending query={labels} rows={3} />
      ) : list.length === 0 ? (
        <EmptyState icon={Tag} title={t('settings.labels.empty')} description={t('settings.labels.emptyHint')} />
      ) : (
        <ul className="flex flex-col rounded-card border border-border-default">
          {list.map((l) => (
            <LabelRow
              key={l.id}
              label={l}
              others={list.filter((x) => x.id !== l.id)}
              onSaved={(n) => labels.set((prev) => sortByName((prev ?? []).map((x) => (x.id === n.id ? n : x))))}
              onDelete={() => setRemoving(l)}
            />
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t('settings.labels.removeTitle', { name: removing?.name ?? '' })}
        description={t('settings.labels.removeText')}
        confirmLabel={t('common.delete')}
        onConfirm={async () => {
          if (!removing) return;
          await api.deleteLabel(removing.id);
          labels.set((prev) => prev?.filter((x) => x.id !== removing.id));
        }}
      />
    </SectionFrame>
  );
}

function NewLabel({ all, onSaved, disabled }: { all: Label[]; onSaved: (l: Label) => void; disabled: boolean }) {
  const { t } = useT();
  const [name, setName] = useState('');
  const [color, setColor] = useState<Label['color']>('gray');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const err = labelNameError(name, all);

  const add = async () => {
    setTried(true);
    if (err || busy || disabled) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.saveLabel({ name: name.trim(), color }));
      setName('');
      setColor('gray');
      setTried(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('settings.labels.new')}>
      <div className="flex items-start gap-control">
        <Field label={t('settings.labels.name')} error={tried && err ? t(err, { n: LABEL_NAME_MAX }) : undefined} className="flex-1">
          <Input value={name} maxLength={LABEL_NAME_MAX + 10} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void add()} />
        </Field>
        <Field label={t('settings.labels.color')}>
          <div className="flex h-[38px] items-center gap-inline">
            <LabelDot color={color} className="size-3" />
            <ColorSelect value={color} onChange={setColor} label={t('settings.labels.color')} />
          </div>
        </Field>
        <FieldAction>
          <Button variant="primary" size="lg" onClick={() => void add()} loading={busy} disabled={disabled}>
            {t('settings.labels.add')}
          </Button>
        </FieldAction>
      </div>
      {error ? (
        <StatusLine tone="error">
          {t('settings.save.failed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
    </Card>
  );
}

function LabelRow({ label, others, onSaved, onDelete }: { label: Label; others: Label[]; onSaved: (l: Label) => void; onDelete: () => void }) {
  const { t } = useT();
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState(label.color);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const dirty = name.trim() !== label.name || color !== label.color;
  const err = dirty ? labelNameError(name, others) : null;

  const save = async () => {
    if (!dirty || err || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.saveLabel({ id: label.id, name: name.trim(), color }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-inline border-b border-border-default px-block py-control last:border-b-0">
      <div className="flex items-center gap-control">
        <LabelDot color={color} className="size-3" />
        <Input
          size="sm"
          value={name}
          invalid={err !== null}
          aria-label={t('settings.labels.nameFor', { name: label.name })}
          className="flex-1"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void save()}
        />
        <ColorSelect value={color} onChange={setColor} label={t('settings.labels.colorFor', { name: label.name })} />
        <Button size="sm" onClick={() => void save()} loading={busy} disabled={!dirty || err !== null}>
          {t('common.save')}
        </Button>
        <IconButton icon={Trash2} size="sm" label={t('settings.labels.remove', { name: label.name })} onClick={onDelete} />
      </div>
      {err ? <StatusLine tone="error">{t(err, { n: LABEL_NAME_MAX })}</StatusLine> : null}
      {error ? (
        <StatusLine tone="error">
          {t('settings.save.failed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
    </li>
  );
}
