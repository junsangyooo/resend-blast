import { useState } from 'react';
import { AtSign, Forward, Trash2 } from 'lucide-react';
import type { AddressEntry, DomainEntry } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, EmptyState, Field, IconButton, InfoTip, Input } from '../../../components/ui';
import { api } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { isEmail } from '../form';
import { Card, FieldAction, SectionFrame, StatusLine } from '../parts';
import { SectionPending } from './Loading';

/** A new address must be on a connected domain (mail to other domains never reaches the Worker). */
export function addressError(address: string, domains: Pick<DomainEntry, 'domain'>[], taken: Pick<AddressEntry, 'address'>[]): Key | null {
  const a = address.trim().toLowerCase();
  if (!isEmail(a)) return 'settings.error.email';
  const domain = a.slice(a.lastIndexOf('@') + 1);
  if (!domains.some((d) => d.domain === domain)) return 'settings.addresses.otherDomain';
  if (taken.some((x) => x.address === a)) return 'settings.addresses.exists';
  return null;
}

export const nameError = (name: string): Key | null => (name.trim().length > 100 ? 'settings.error.tooLong' : null);

/** 주소: our addresses with display names (sidebar). Forward copies come from setup's routing step and stay read-only. */
export function AddressesSection() {
  const { t } = useT();
  const addresses = useQuery(() => api.addresses(), []);
  const domains = useQuery(() => api.domains(), []);
  const [removing, setRemoving] = useState<AddressEntry | null>(null);
  const list = addresses.data;

  return (
    <SectionFrame title={t('settings.section.addresses')} description={t('settings.addresses.description')}>
      <NewAddress domains={domains.data} taken={list ?? []} onSaved={(a) => addresses.set((l) => [...(l ?? []).filter((x) => x.address !== a.address), a].sort((x, y) => x.address.localeCompare(y.address)))} />
      {domains.error ? (
        <StatusLine
          tone="error"
          action={
            <Button size="sm" onClick={domains.retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('settings.addresses.domainsFailed')} · {t(errorKey(domains.error))}
        </StatusLine>
      ) : null}
      {!list ? (
        <SectionPending query={addresses} rows={3} />
      ) : list.length === 0 ? (
        <EmptyState icon={AtSign} title={t('settings.addresses.empty')} description={t('settings.addresses.emptyHint')} />
      ) : (
        <ul className="flex flex-col rounded-card border border-border-default">
          {list.map((a) => (
            <AddressRow key={a.address} entry={a} onSaved={(n) => addresses.set((l) => l?.map((x) => (x.address === n.address ? n : x)))} onDelete={() => setRemoving(a)} />
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t('settings.addresses.removeTitle', { address: removing?.address ?? '' })}
        description={t('settings.addresses.removeText')}
        confirmLabel={t('common.delete')}
        onConfirm={async () => {
          if (!removing) return;
          await api.deleteAddress(removing.address);
          addresses.set((l) => l?.filter((x) => x.address !== removing.address));
        }}
      />
    </SectionFrame>
  );
}

function NewAddress({ domains, taken, onSaved }: { domains: DomainEntry[] | undefined; taken: AddressEntry[]; onSaved: (a: AddressEntry) => void }) {
  const { t } = useT();
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const addrErr = domains ? addressError(address, domains, taken) : null;
  const nErr = nameError(name);

  const add = async () => {
    setTried(true);
    if (!domains || addrErr || nErr || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.saveAddress({ address: address.trim().toLowerCase(), name: name.trim() || null }));
      setAddress('');
      setName('');
      setTried(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const enter = (e: { key: string; nativeEvent: { isComposing: boolean } }) => e.key === 'Enter' && !e.nativeEvent.isComposing && void add();

  return (
    <Card title={t('settings.addresses.new')}>
      <div className="grid grid-cols-[1fr_1fr_auto] items-start gap-control">
        <Field label={t('settings.addresses.address')} error={tried && addrErr ? t(addrErr) : undefined}>
          <Input value={address} type="email" placeholder={domains?.[0] ? `help@${domains[0].domain}` : 'help@example.com'} onChange={(e) => setAddress(e.target.value)} onKeyDown={enter} />
        </Field>
        <Field label={t('settings.addresses.name')} error={tried && nErr ? t(nErr, { n: 100 }) : undefined}>
          <Input value={name} placeholder={t('settings.addresses.namePlaceholder')} onChange={(e) => setName(e.target.value)} onKeyDown={enter} />
        </Field>
        <FieldAction>
          <Button variant="primary" size="lg" onClick={() => void add()} loading={busy} disabled={!domains}>
            {t('settings.addresses.add')}
          </Button>
        </FieldAction>
      </div>
      {error ? (
        <StatusLine tone="error">
          {t('settings.addresses.saveFailed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
    </Card>
  );
}

function AddressRow({ entry, onSaved, onDelete }: { entry: AddressEntry; onSaved: (a: AddressEntry) => void; onDelete: () => void }) {
  const { t } = useT();
  const [name, setName] = useState(entry.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const dirty = name.trim() !== (entry.name ?? '');
  const nErr = nameError(name);

  const save = async () => {
    if (!dirty || nErr || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.saveAddress({ address: entry.address, name: name.trim() || null }));
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-inline border-b border-border-default p-block last:border-b-0">
      <div className="flex items-center gap-control">
        <span className="w-[280px] shrink-0 truncate text-body-strong font-medium" title={entry.address}>
          {entry.address}
        </span>
        <Input
          size="sm"
          value={name}
          aria-label={t('settings.addresses.nameFor', { address: entry.address })}
          placeholder={t('settings.addresses.namePlaceholder')}
          invalid={nErr !== null}
          className="flex-1"
          onChange={(e) => {
            setName(e.target.value);
            setSaved(false);
          }}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void save()}
        />
        <Button size="sm" onClick={() => void save()} loading={busy} disabled={!dirty || nErr !== null}>
          {saved && !dirty ? t('settings.save.saved') : t('common.save')}
        </Button>
        <IconButton icon={Trash2} size="sm" label={t('settings.addresses.remove', { address: entry.address })} onClick={onDelete} />
      </div>
      {entry.forwardTo.length ? (
        <div className="flex flex-wrap items-center gap-inline text-caption text-text-muted">
          <Forward size={14} aria-hidden />
          {t('settings.addresses.forward')}
          {entry.forwardTo.map((f) => (
            <Badge key={f}>{f}</Badge>
          ))}
          <InfoTip label={t('settings.addresses.forwardInfoLabel')}>{t('settings.addresses.forwardInfo')}</InfoTip>
        </div>
      ) : null}
      {nErr ? <StatusLine tone="error">{t(nErr, { n: 100 })}</StatusLine> : null}
      {error ? (
        <StatusLine tone="error">
          {t('settings.addresses.saveFailed')} · {t(errorKey(error))}
        </StatusLine>
      ) : null}
    </li>
  );
}
