import { useState } from 'react';
import { MonitorSmartphone, Unplug } from 'lucide-react';
import type { Device } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, EmptyState, Table, type Column } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useT } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { dateTime } from '../../../lib/format';
import { SectionFrame } from '../parts';
import { SectionPending } from './Loading';

/** This device first, then the most recently used. */
export const sortDevices = (list: Device[]) =>
  [...list].sort((a, b) => Number(b.current) - Number(a.current) || (b.lastUsedAt ?? b.createdAt).localeCompare(a.lastUsedAt ?? a.createdAt));

/** 기기: every install (Mac, Windows, web server) with its own Worker token. This device cannot disconnect itself. */
export function DevicesSection() {
  const { t, lang } = useT();
  const devices = useQuery(() => api.devices(), []);
  const [revoking, setRevoking] = useState<Device | null>(null);

  const columns: Column<Device>[] = [
    {
      key: 'name',
      header: t('settings.devices.col.name'),
      cell: (d) => (
        <span className="flex flex-wrap items-center gap-inline">
          <span className="font-medium break-all">{d.name}</span>
          {d.current ? <Badge tone="accent">{t('settings.devices.current')}</Badge> : null}
        </span>
      ),
    },
    { key: 'created', header: t('settings.devices.col.created'), cell: (d) => dateTime(d.createdAt, lang), width: '140px' },
    { key: 'used', header: t('settings.devices.col.used'), cell: (d) => (d.lastUsedAt ? dateTime(d.lastUsedAt, lang) : t('settings.devices.neverUsed')), width: '140px' },
    {
      key: 'revoke',
      header: <span className="sr-only">{t('settings.devices.revoke')}</span>,
      align: 'end',
      width: '120px',
      cell: (d) =>
        d.current ? (
          <span className="whitespace-nowrap text-caption text-text-muted">{t('settings.devices.self')}</span>
        ) : (
          <Button size="sm" icon={Unplug} onClick={() => setRevoking(d)} aria-label={t('settings.devices.revokeName', { name: d.name })}>
            {t('settings.devices.revoke')}
          </Button>
        ),
    },
  ];

  return (
    <SectionFrame title={t('settings.section.devices')} description={t('settings.devices.description')}>
      {!devices.data ? (
        <SectionPending query={devices} rows={2} />
      ) : devices.data.length === 0 ? (
        <EmptyState icon={MonitorSmartphone} title={t('settings.devices.empty')} />
      ) : (
        <Table label={t('settings.section.devices')} columns={columns} rows={sortDevices(devices.data)} rowKey={(d) => d.id} />
      )}
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={t('settings.devices.revokeTitle', { name: revoking?.name ?? '' })}
        description={t('settings.devices.revokeText')}
        confirmLabel={t('settings.devices.revoke')}
        onConfirm={async () => {
          if (!revoking) return;
          await api.revokeDevice(revoking.id);
          devices.set((l) => l?.filter((d) => d.id !== revoking.id));
        }}
      />
    </SectionFrame>
  );
}
