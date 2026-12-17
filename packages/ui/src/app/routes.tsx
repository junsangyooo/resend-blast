import { useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { onUnauthorized } from '../lib/api';
import { paths } from '../lib/routes';
import { AppShell } from './AppShell';
import { MailPage } from '../features/mail';
import { ComposePage } from '../features/compose';
import { EmailsPage } from '../features/emails';
import { BulkPage } from '../features/bulk';
import { HistoryPage } from '../features/history';
import { ListsPage } from '../features/lists';
import { NotificationsPage } from '../features/notifications';
import { AiPage } from '../features/ai';
import { SettingsPage } from '../features/settings';
import { SetupPage } from '../features/setup';
import { DeviceRevoked } from '../features/settings/DeviceRevoked';
import { useSession } from './session';

/**
 * Every screen. Before setup, everything but /setup leads to /setup. Unknown paths (app://ui/index.html at
 * launch) lead to the inbox, or back to the wizard while a started setup is unfinished (receiving works from
 * step 3, so the app itself stays open meanwhile). A device whose token the Worker refuses (revoked from another
 * device) sees only "Device disconnected" until it reconnects; on the desktop a 401 re-reads /app-config to find out.
 */
export function AppRoutes({ configured, setupSaved }: { configured: boolean; setupSaved: boolean }) {
  const { config, reload } = useSession();
  const desktop = config.mode !== 'server';
  useEffect(() => (desktop ? onUnauthorized(reload) : undefined), [desktop, reload]);
  if (configured && config.deviceRevoked) return <DeviceRevoked onReconnected={reload} />;
  return (
    <Routes>
      <Route path="/setup" element={<SetupPage />} />
      {configured ? (
        <Route element={<AppShell />}>
          <Route path="/mail/:folder/:messageId?" element={<MailPage />} />
          <Route path="/compose" element={<ComposePage />} />
          <Route path="/emails/:id?" element={<EmailsPage />} />
          <Route path="/bulk" element={<BulkPage />} />
          <Route path="/history/:id?" element={<HistoryPage />} />
          <Route path="/lists/:id?" element={<ListsPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          <Route path="/ai" element={<AiPage />} />
          <Route path="/settings/:section?" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to={setupSaved ? paths.setup() : paths.mail()} replace />} />
        </Route>
      ) : (
        <Route path="*" element={<Navigate to={paths.setup()} replace />} />
      )}
    </Routes>
  );
}
