import { useState } from 'react';
import { ApiError } from '@email-blast/api';
import { Button, ErrorState } from '../../components/ui';
import { host } from '../../lib/api';
import { useT } from '../../lib/i18n';

/**
 * The Worker refuses this device's token (revoked in Settings › Devices on another device): every screen would
 * fail, so this one stays until "Reconnect" gives the device a new token. A server whose token comes from
 * WORKER_TOKEN has to replace it there.
 */
export function DeviceRevoked({ onReconnected }: { onReconnected: () => void }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const reconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      await host.reconnectDevice();
      onReconnected();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const envToken = error instanceof ApiError && error.code === 'not_configured';
  return (
    <main className="flex h-full items-center justify-center p-section">
      <div role="alert" className="flex max-w-[28rem] flex-col items-center gap-inline text-center">
        <h1 className="text-heading-1 font-semibold">{t('settings.deviceRevoked.title')}</h1>
        <p className="text-body-sm text-text-muted">{t('settings.deviceRevoked.body')}</p>
        <div className="pt-tight">
          <Button variant="primary" onClick={() => void reconnect()} loading={busy}>
            {t('settings.deviceRevoked.reconnect')}
          </Button>
        </div>
        {envToken ? (
          <p className="text-body-sm text-text-muted">{t('settings.deviceRevoked.envToken')}</p>
        ) : error ? (
          <ErrorState inline title={t('settings.deviceRevoked.failed')} error={error} />
        ) : null}
      </div>
    </main>
  );
}
