import { useEffect, useId, useState } from 'react';
import type { ListSummary } from '@email-blast/api';
import { Button, Dialog, Field, Input } from '../../components/ui';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT } from '../../lib/i18n';

interface Props {
  open: boolean;
  /** Renames this list; creates a new one when absent. */
  list?: ListSummary;
  onClose: () => void;
  onSaved: (list: ListSummary) => void;
}

const NAME_MAX = 200;

/** Create or rename a list. Enter saves. */
export function ListNameDialog({ open, list, onClose, onSaved }: Props) {
  const { t } = useT();
  const formId = useId();
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!open) return;
    setName(list?.name ?? '');
    setTried(false);
    setError(null);
  }, [open, list]);

  const blank = !name.trim();
  const save = async () => {
    setTried(true);
    if (blank) return;
    setBusy(true);
    setError(null);
    try {
      const saved = list ? await api.renameList(list.id, { name: name.trim() }) : await api.createList({ name: name.trim() });
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!busy}
      size="sm"
      title={list ? t('lists.rename') : t('lists.new')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={busy}>
            {list ? t('lists.form.save') : t('lists.form.create')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="flex flex-col gap-control"
      >
        <Field label={t('lists.form.name')} required error={tried && blank ? t('lists.form.nameRequired') : undefined}>
          <Input value={name} maxLength={NAME_MAX} placeholder={t('lists.form.namePlaceholder')} onChange={(e) => setName(e.target.value)} />
        </Field>
        {error ? (
          <p role="alert" className="text-body-sm text-status-error">
            {t('lists.saveFailed')} · {t(errorKey(error))}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
