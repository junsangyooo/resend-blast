import { useState } from 'react';
import { Pencil, Plus, Signature as SignatureIcon, Trash2 } from 'lucide-react';
import type { AddressEntry, Signature, SignatureInput } from '@email-blast/api';
import { Badge, Button, Checkbox, ConfirmDialog, Dialog, EmptyState, Field, IconButton, Input, Textarea } from '../../../components/ui';
import { api } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { isHttpUrl, type Errors } from '../form';
import { SectionFrame, StatusLine } from '../parts';
import { SectionPending } from './Loading';

export interface SignatureForm {
  name: string;
  text: string;
  logoUrl: string;
  defaultFor: string[];
}

export const signatureForm = (s: Signature | null): SignatureForm => ({ name: s?.name ?? '', text: s?.text ?? '', logoUrl: s?.logoUrl ?? '', defaultFor: s?.defaultFor ?? [] });

export function validateSignature(f: SignatureForm): Errors<SignatureForm> {
  const e: Errors<SignatureForm> = {};
  const name = f.name.trim();
  if (!name) e.name = 'settings.error.required';
  else if (name.length > 100) e.name = 'settings.error.tooLong';
  if (f.text.length > 10_000) e.text = 'settings.error.tooLong';
  if (f.logoUrl.trim() && !isHttpUrl(f.logoUrl.trim())) e.logoUrl = 'settings.error.httpUrl';
  return e;
}

export const signatureInput = (f: SignatureForm): SignatureInput => ({ name: f.name.trim(), text: f.text, logoUrl: f.logoUrl.trim() || null, defaultFor: f.defaultFor });

/** Signatures that would lose an address default when `defaultFor` is saved on `id` (the Worker moves it). */
export function movedDefaults(list: Signature[], id: string | null, defaultFor: string[]): { address: string; from: string }[] {
  return list.flatMap((s) => (s.id === id ? [] : s.defaultFor.filter((a) => defaultFor.includes(a)).map((address) => ({ address, from: s.name }))));
}

/** 서명: list, add/edit in a dialog, delete with confirmation; each address has at most one default signature. */
export function SignaturesSection() {
  const { t } = useT();
  const list = useQuery(() => api.signatures(), []);
  const addresses = useQuery(() => api.addresses(), []);
  const [editing, setEditing] = useState<Signature | 'new' | null>(null);
  const [removing, setRemoving] = useState<Signature | null>(null);

  return (
    <SectionFrame
      title={t('settings.section.signatures')}
      actions={
        <Button size="sm" variant="primary" icon={Plus} onClick={() => setEditing('new')}>
          {t('settings.signatures.new')}
        </Button>
      }
    >
      {!list.data ? (
        <SectionPending query={list} rows={2} />
      ) : list.data.length === 0 ? (
        <EmptyState
          icon={SignatureIcon}
          title={t('settings.signatures.empty')}
          description={t('settings.signatures.emptyHint')}
          action={
            <Button size="sm" variant="primary" icon={Plus} onClick={() => setEditing('new')}>
              {t('settings.signatures.new')}
            </Button>
          }
        />
      ) : (
        <ul className="flex flex-col gap-control">
          {list.data.map((s) => (
            <li key={s.id} className="flex gap-control rounded-card border border-border-default p-block">
              <div className="flex min-w-0 flex-1 flex-col gap-inline">
                <span className="text-body-strong font-semibold">{s.name}</span>
                {s.logoUrl ? <img src={s.logoUrl} alt="" className="max-h-8 max-w-[160px] object-contain" referrerPolicy="no-referrer" /> : null}
                <p className="line-clamp-3 text-body-sm whitespace-pre-line text-text-muted">{s.text || t('settings.signatures.noText')}</p>
                {s.defaultFor.length ? (
                  <div className="flex flex-wrap items-center gap-tight">
                    <span className="text-caption text-text-muted">{t('settings.signatures.defaultFor')}</span>
                    {s.defaultFor.map((a) => (
                      <Badge key={a} tone="accent">
                        {a}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-start gap-tight">
                <IconButton icon={Pencil} label={t('settings.signatures.edit', { name: s.name })} onClick={() => setEditing(s)} />
                <IconButton icon={Trash2} label={t('settings.signatures.remove', { name: s.name })} onClick={() => setRemoving(s)} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <SignatureEditor
          signature={editing === 'new' ? null : editing}
          all={list.data ?? []}
          addresses={addresses.data}
          addressesError={addresses.error}
          onRetryAddresses={addresses.retry}
          onClose={() => setEditing(null)}
          onSaved={() => list.retry()}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t('settings.signatures.removeTitle', { name: removing?.name ?? '' })}
        description={t('settings.signatures.removeText')}
        confirmLabel={t('common.delete')}
        onConfirm={async () => {
          if (!removing) return;
          await api.deleteSignature(removing.id);
          list.set((l) => l?.filter((s) => s.id !== removing.id));
        }}
      />
    </SectionFrame>
  );
}

interface EditorProps {
  signature: Signature | null;
  all: Signature[];
  addresses: AddressEntry[] | undefined;
  addressesError: unknown;
  onRetryAddresses: () => void;
  onClose: () => void;
  onSaved: () => void;
}

function SignatureEditor({ signature, all, addresses, addressesError, onRetryAddresses, onClose, onSaved }: EditorProps) {
  const { t } = useT();
  const [f, setF] = useState<SignatureForm>(() => signatureForm(signature));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const errors = tried ? validateSignature(f) : {};
  const moved = movedDefaults(all, signature?.id ?? null, f.defaultFor);
  const limits = { name: 100, text: 10_000 } as const;

  const save = async () => {
    setTried(true);
    if (Object.keys(validateSignature(f)).length || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.saveSignature(signatureInput(f), signature?.id);
      onSaved();
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (address: string, on: boolean) => setF({ ...f, defaultFor: on ? [...f.defaultFor, address] : f.defaultFor.filter((a) => a !== address) });

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!busy}
      size="lg"
      title={signature ? t('settings.signatures.editTitle') : t('settings.signatures.newTitle')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-block">
        <Field label={t('settings.signatures.name')} required error={errors.name ? t(errors.name, { n: limits.name }) : undefined}>
          <Input value={f.name} placeholder={t('settings.signatures.namePlaceholder')} onChange={(e) => setF({ ...f, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void save()} />
        </Field>
        <Field label={t('settings.signatures.text')} hint={t('settings.signatures.textHint')} error={errors.text ? t(errors.text, { n: limits.text }) : undefined}>
          <Textarea rows={6} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
        </Field>
        <Field label={t('settings.signatures.logoUrl')} error={errors.logoUrl ? t(errors.logoUrl) : undefined}>
          <Input value={f.logoUrl} inputMode="url" placeholder="https://example.com/logo.png" onChange={(e) => setF({ ...f, logoUrl: e.target.value })} />
        </Field>
        <Field label={t('settings.signatures.defaultFor')} hint={t('settings.signatures.defaultForHint')}>
          {addresses === undefined ? (
            addressesError ? (
              <StatusLine
                tone="error"
                action={
                  <Button size="sm" onClick={onRetryAddresses}>
                    {t('common.retry')}
                  </Button>
                }
              >
                {t('settings.signatures.addressesFailed')} · {t(errorKey(addressesError))}
              </StatusLine>
            ) : (
              <span className="text-body-sm text-text-muted">{t('common.loading')}</span>
            )
          ) : addresses.length === 0 ? (
            <span className="text-body-sm text-text-muted">{t('settings.signatures.noAddresses')}</span>
          ) : (
            <div className="grid grid-cols-2 gap-inline">
              {addresses.map((a) => (
                <Checkbox key={a.address} checked={f.defaultFor.includes(a.address)} onChange={(on) => toggle(a.address, on)} label={a.address} />
              ))}
            </div>
          )}
        </Field>
        {moved.length ? <StatusLine tone="warning">{t('settings.signatures.moves', { list: moved.map((m) => `${m.address} (${m.from})`).join(', ') })}</StatusLine> : null}
        {error ? (
          <StatusLine tone="error">
            {t('settings.save.failed')} · {t(errorKey(error))}
          </StatusLine>
        ) : null}
      </div>
    </Dialog>
  );
}
