import { Link, useLocation } from 'react-router';
import { Bell, BookUser, History, LayoutTemplate, LogOut, Megaphone, PenSquare, Settings, Sparkles, type LucideIcon } from 'lucide-react';
import { NavItem, NavSection } from '../components/NavItem';
import { Skeleton, buttonClasses, cx, useToast } from '../components/ui';
import { api, host } from '../lib/api';
import { errorKey } from '../lib/errors';
import { useT, type Key } from '../lib/i18n';
import { useQuery } from '../lib/query';
import { useNotificationsChanged } from '../lib/notificationsSync';
import { paths } from '../lib/routes';
import { MailNav } from '../features/mail/MailNav';
import { useMailbox } from '../features/mail/mailbox';
import { useSession } from './session';

const UNREAD_REFRESH_MS = 60_000;

const TOOLS: { to: string; icon: LucideIcon; label: Key }[] = [
  { to: paths.emails(), icon: LayoutTemplate, label: 'emails.title' },
  { to: paths.bulk(), icon: Megaphone, label: 'bulk.title' },
  { to: paths.history(), icon: History, label: 'history.title' },
  { to: paths.lists(), icon: BookUser, label: 'lists.title' },
  { to: paths.notifications(), icon: Bell, label: 'notifications.title' },
  { to: paths.ai(), icon: Sparkles, label: 'ai.title' },
  { to: paths.settings(), icon: Settings, label: 'settings.title' },
];

/** Section of the app a path belongs to (`/settings/ai` → `/settings`). */
const sectionOf = (path: string) => `/${path.split('/')[1] ?? ''}`;

function Workspace() {
  const { t } = useT();
  const mailbox = useMailbox();
  const data = mailbox.data;
  if (!data) {
    return (
      <div className="flex flex-col gap-tight px-inline" aria-busy={!mailbox.error}>
        <span className="truncate text-label font-medium">Email Blast</span>
        {mailbox.error ? null : <Skeleton className="h-3 w-24" />}
      </div>
    );
  }
  const domains = data.domains;
  const sub = domains.length === 1 ? domains[0].domain : domains.length > 1 ? t('app.workspace.domains', { n: domains.length }) : null;
  return (
    <div className="px-inline">
      <div className="truncate text-label font-medium">{data.workspace.name || 'Email Blast'}</div>
      {sub ? <div className="truncate text-caption text-text-muted">{sub}</div> : null}
    </div>
  );
}

/** Unread notifications, as a badge on the nav row. A failed count shows no badge (the screen itself reports it). */
function useUnreadNotifications(): string | null {
  const q = useQuery(() => api.notifications({ unread: true }), [], { pollMs: UNREAD_REFRESH_MS });
  useNotificationsChanged(q.retry);
  const n = q.data?.items.length ?? 0;
  if (!n) return null;
  return q.data?.nextCursor ? `${n}+` : String(n);
}

function SignOut() {
  const { t } = useT();
  const toast = useToast();
  const { reload } = useSession();
  const signOut = async () => {
    try {
      await host.signOut();
      reload();
    } catch (e) {
      toast({ tone: 'error', message: `${t('app.signOutFailed')} · ${t(errorKey(e))}` });
    }
  };
  return (
    <button type="button" onClick={signOut} className="flex h-7 w-full items-center gap-inline rounded-control px-inline text-left text-label font-medium hover:bg-bg-default/60">
      <LogOut size={18} strokeWidth={1.5} className="text-icon-default" aria-hidden />
      {t('app.signOut')}
    </button>
  );
}

export function Sidebar() {
  const { t } = useT();
  const { pathname } = useLocation();
  const { config } = useSession();
  const unread = useUnreadNotifications();
  const section = sectionOf(pathname);

  return (
    <nav aria-label={t('app.nav.label')} className="flex h-full w-[var(--width-sidebar)] shrink-0 flex-col gap-control bg-bg-sidebar py-block">
      <div className="flex flex-col gap-control px-control">
        <Workspace />
        <Link to={paths.compose()} className={cx(buttonClasses('secondary', 'sm'), 'w-full')} aria-current={section === '/compose' ? 'page' : undefined}>
          <PenSquare size={16} strokeWidth={1.75} aria-hidden />
          {t('compose.title')}
        </Link>
      </div>
      {/* Many addresses scroll here; the tools below stay in view. */}
      <div className="flex min-h-0 flex-1 flex-col gap-control overflow-y-auto px-control">
        <MailNav />
      </div>
      <NavSection className="px-control">
        {TOOLS.map((tool) => (
          <NavItem
            key={tool.to}
            to={tool.to}
            icon={tool.icon}
            label={t(tool.label)}
            selected={section === sectionOf(tool.to)}
            count={tool.to === paths.notifications() ? (unread ?? undefined) : undefined}
            countStrong
          />
        ))}
        {config.mode === 'server' ? <SignOut /> : null}
      </NavSection>
    </nav>
  );
}
