import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { FileUp, Plus, Search, ShieldOff, X } from 'lucide-react';
import type { Suppression, SuppressionReason } from '@email-blast/api';
import { isValidEmail } from '@email-blast/core/recipients';
import { Badge, Button, Checkbox, Dialog, EmptyState, ErrorState, Field, IconButton, Input, Skeleton, Table, useToast, type Tone } from '../../components/ui';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT, type T } from '../../lib/i18n';
import { usePaged } from '../../lib/paged';
import { paths } from '../../lib/routes';
import { dateOnly } from '../../lib/format';
import { useDebounced } from '../../lib/useDebounced';
import { ImportDialog } from './ImportDialog';

const REASON_TONE: Record<SuppressionReason, Tone> = { unsubscribe: 'neutral', manual: 'neutral', bounce: 'warning', complaint: 'error' };

/** Who added it, as a label (and a link to the send for 'send:<id>'). */
export function sourceLabel(source: string | null, t: T): { text: string; to?: string } {
  if (!source) return { text: t('lists.sup.source.unknown') };
  const [kind, ...rest] = source.split(':');
  const value = rest.join(':');
  if (kind === 'app') return { text: t('lists.sup.source.app') };
  if (kind === 'link') return { text: t('lists.sup.source.link') };
  if (kind === 'agent' && value) return { text: t('lists.sup.source.agent', { name: value }) };
  if (kind === 'send' && value) return { text: t('lists.sup.source.send'), to: paths.history(value) };
  if (kind === 'resend') return { text: t('lists.sup.source.provider') };
  return { text: t('lists.sup.source.unknown') };
}

/** Addresses left out of every send: search, add, remove (bounce and complaint removals need a risk check). */
export function Suppressions() {
  const { t, lang } = useT();
  const toast = useToast();
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim(), 300);
  const rows = usePaged((cursor) => api.suppressions({ q: query || undefined, cursor }), [query], { key: (s) => s.email });
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [removing, setRemoving] = useState<Suppression | null>(null);
  const [ack, setAck] = useState(false);

  useEffect(() => setAck(false), [removing]);
  const risky = removing?.reason === 'bounce' || removing?.reason === 'complaint';

  return (
    <div className="flex flex-col gap-block">
      <div className="flex items-center gap-inline">
        <Input
          icon={Search}
          size="sm"
          subtle
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('lists.sup.search')}
          aria-label={t('lists.sup.search')}
          className="w-[320px]"
        />
        <span className="flex-1" />
        <Button size="sm" icon={FileUp} onClick={() => setImporting(true)}>
          {t('lists.sup.import')}
        </Button>
        <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>
          {t('lists.sup.add')}
        </Button>
      </div>

      {rows.error ? (
        <ErrorState title={t('lists.sup.loadError')} error={rows.error} onRetry={rows.retry} />
      ) : rows.items === undefined ? (
        <div aria-busy className="flex flex-col gap-inline">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : rows.items.length === 0 ? (
        query ? (
          <EmptyState icon={Search} title={t('lists.sup.noMatch')} />
        ) : (
          <EmptyState
            icon={ShieldOff}
            title={t('lists.sup.empty')}
            description={t('lists.sup.emptyHint')}
            action={
              <Button icon={Plus} onClick={() => setAdding(true)}>
                {t('lists.sup.add')}
              </Button>
            }
          />
        )
      ) : (
        <>
          <Table
            label={t('lists.tab.suppressions')}
            rows={rows.items}
            rowKey={(s) => s.email}
            columns={[
              {
                key: 'email',
                header: t('lists.sup.col.email'),
                cell: (s) => (
                  <span className="block max-w-[360px] truncate" title={s.email}>
                    {s.email}
                  </span>
                ),
              },
              { key: 'reason', header: t('lists.sup.col.reason'), width: '120px', cell: (s) => <Badge tone={REASON_TONE[s.reason]}>{t(`lists.sup.reason.${s.reason}`)}</Badge> },
              {
                key: 'source',
                header: t('lists.sup.col.source'),
                width: '200px',
                cell: (s) => {
                  const src = sourceLabel(s.source, t);
                  return src.to ? (
                    <Link to={src.to} className="block truncate text-accent-default hover:underline">
                      {src.text}
                    </Link>
                  ) : (
                    <span className="block truncate text-text-muted" title={src.text}>
                      {src.text}
                    </span>
                  );
                },
              },
              { key: 'date', header: t('lists.sup.col.date'), width: '130px', cell: (s) => <span className="text-text-muted">{dateOnly(s.createdAt, lang)}</span> },
              {
                key: 'remove',
                header: <span className="sr-only">{t('lists.col.actions')}</span>,
                width: '48px',
                align: 'end',
                cell: (s) => <IconButton icon={X} size="sm" label={t('lists.sup.remove', { email: s.email })} onClick={() => setRemoving(s)} />,
              },
            ]}
          />
          {rows.moreError ? <ErrorState inline title={t('common.loadFailed')} error={rows.moreError} onRetry={rows.loadMore} /> : null}
          {rows.hasMore ? (
            <div>
              <Button size="sm" onClick={rows.loadMore} loading={rows.loadingMore}>
                {t('lists.detail.loadMore')}
              </Button>
            </div>
          ) : null}
        </>
      )}

      <ImportDialog open={importing} target={{ kind: 'suppressions', onChanged: rows.retry }} onClose={() => setImporting(false)} />
      <AddSuppression
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={(s) => {
          toast({ message: t('lists.sup.added'), tone: 'success' });
          rows.set((items) => [s, ...items.filter((x) => x.email !== s.email)]);
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={removing ? t('lists.sup.removeTitle', { email: removing.email }) : ''}
        description={t('lists.sup.removeFact')}
        confirmLabel={t('lists.sup.removeSubmit')}
        confirmDisabled={risky && !ack}
        onConfirm={async () => {
          if (!removing) return;
          await api.removeSuppression(removing.email);
          rows.set((items) => items.filter((x) => x.email !== removing.email));
          toast({ message: t('lists.sup.removed'), tone: 'success' });
        }}
      >
        {risky ? (
          <>
            <p className="rounded-control bg-bg-warning px-control py-inline text-body-sm text-status-warning">
              {removing?.reason === 'bounce' ? t('lists.sup.removeBounce') : t('lists.sup.removeComplaint')}
            </p>
            <Checkbox label={t('lists.sup.removeAck')} checked={ack} onChange={setAck} />
          </>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

function AddSuppression({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (s: Suppression) => void }) {
  const { t } = useT();
  const formId = useId();
  const [email, setEmail] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!open) return;
    setEmail('');
    setTried(false);
    setError(null);
  }, [open]);
  const valid = isValidEmail(email);
  const submit = async () => {
    setTried(true);
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      onAdded(await api.addSuppression(email.trim().toLowerCase(), 'manual'));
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
      title={t('lists.sup.addTitle')}
      description={t('lists.sup.addHint')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={busy}>
            {t('lists.sup.addSubmit')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-control"
      >
        <Field label={t('lists.sup.col.email')} required error={tried && !valid ? t('lists.sup.invalid') : undefined}>
          <Input type="email" value={email} maxLength={320} placeholder="name@example.com" onChange={(e) => setEmail(e.target.value)} />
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
