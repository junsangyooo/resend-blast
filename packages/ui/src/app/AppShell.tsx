import { Outlet } from 'react-router';
import { MailboxProvider } from '../features/mail/mailbox';
import { AlertBand } from './AlertBand';
import { Sidebar } from './Sidebar';

/** Pinned alert band on top, then the sidebar and the routed screen. */
export function AppShell() {
  return (
    <MailboxProvider>
      <div className="flex h-full flex-col">
        <AlertBand />
        <div className="flex min-h-0 flex-1">
          <Sidebar />
          <main className="flex min-w-0 flex-1 flex-col">
            <Outlet />
          </main>
        </div>
      </div>
    </MailboxProvider>
  );
}
