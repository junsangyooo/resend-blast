import { useEffect, useState, type ReactNode } from 'react';
import { useT } from '../../lib/i18n';
import { errorKey } from '../../lib/errors';
import { Button } from './Button';
import { Dialog } from './Dialog';

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  /** The one-line consequence ('주소 120개 함께 삭제 · 발송 기록 유지'). */
  description?: ReactNode;
  confirmLabel: string;
  /** Runs the action; the dialog closes when it resolves and stays open with the cause when it throws. */
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
  /** Red confirm button (deleting, stopping). Default true. */
  danger?: boolean;
  /** Keeps the confirm button off until the person has done something in `children` (a risk checkbox). */
  confirmDisabled?: boolean;
  /** Extra facts or a check under the description. */
  children?: ReactNode;
}

/** Destructive or far-reaching action: says what happens, runs it, keeps the dialog open with the cause on failure. */
export function ConfirmDialog({ open, title, description, confirmLabel, onConfirm, onClose, danger = true, confirmDisabled = false, children }: ConfirmDialogProps) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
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
      title={title}
      description={description}
      size="sm"
      dismissible={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={() => void run()} loading={busy} disabled={confirmDisabled}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children || error ? (
        <div className="flex flex-col gap-control">
          {children}
          {error ? (
            <p role="alert" className="text-body-sm text-status-error">
              {t(errorKey(error))}
            </p>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
