import { useEffect, useMemo } from 'react';
import { ErrorState, Spinner } from '../components/ui';
import { host, onUnauthorized } from '../lib/api';
import { useT } from '../lib/i18n';
import { useQuery } from '../lib/query';
import { AppRoutes } from './routes';
import { SessionCtx } from './session';
import { SignIn } from './SignIn';

/**
 * GET /app-config decides what the screen shows: loading, failure with retry, server sign-in,
 * first setup (not configured) or the app. In server mode a 401 from /api or /host re-reads it,
 * so an ended session lands on sign-in.
 */
export function Boot() {
  const { t } = useT();
  const cfg = useQuery(() => host.config(), []);
  const reload = cfg.retry;
  const serverMode = cfg.data?.mode === 'server';

  useEffect(() => (serverMode ? onUnauthorized(reload) : undefined), [serverMode, reload]);

  const session = useMemo(() => (cfg.data ? { config: cfg.data, reload } : null), [cfg.data, reload]);

  if (!session) {
    return (
      <main className="flex h-full items-center justify-center">
        {cfg.error ? (
          <ErrorState title={t('app.bootError')} error={cfg.error} onRetry={reload} />
        ) : (
          <span className="flex items-center gap-inline text-body-sm text-text-muted" aria-busy="true">
            <Spinner />
            {t('common.loading')}
          </span>
        )}
      </main>
    );
  }
  if (session.config.mode === 'server' && !session.config.signedIn) return <SignIn auth={session.config.auth} onDone={reload} />;
  return (
    <SessionCtx.Provider value={session}>
      <AppRoutes configured={session.config.configured} setupSaved={session.config.setupSaved} />
    </SessionCtx.Provider>
  );
}
