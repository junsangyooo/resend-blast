import { useState } from 'react';
import { BookUser, LogOut } from 'lucide-react';
import { Link } from 'react-router';
import { Button, buttonClasses } from '../../../components/ui';
import { host } from '../../../lib/api';
import { errorKey } from '../../../lib/errors';
import { useT } from '../../../lib/i18n';
import { paths } from '../../../lib/routes';
import { useSession } from '../../../app/session';
import { Card, Facts, SectionFrame, StatusLine } from '../parts';

const PLATFORM: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** 계정: app version and platform; on the web server also sign out. */
export function AccountSection() {
  const { t } = useT();
  const { config, reload } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const server = config.mode === 'server';

  const signOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await host.signOut();
      reload();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <SectionFrame title={t('settings.section.account')}>
      <Card title={t('settings.account.app')}>
        <Facts
          rows={[
            [t('settings.account.version'), <span className="font-code">{config.version}</span>],
            [t('settings.account.mode'), server ? t('settings.account.server') : t('settings.account.desktop')],
            [t('settings.account.platform'), PLATFORM[config.platform] ?? config.platform],
          ]}
        />
      </Card>
      {server ? (
        <Card title={t('settings.account.session')} description={t('settings.account.sessionFact')}>
          {error ? (
            <StatusLine tone="error">
              {t('app.signOutFailed')} · {t(errorKey(error))}
            </StatusLine>
          ) : null}
          <div>
            <Button icon={LogOut} onClick={() => void signOut()} loading={busy}>
              {t('app.signOut')}
            </Button>
          </div>
        </Card>
      ) : null}
    </SectionFrame>
  );
}

/** 수신 거부: the list itself lives in 주소록 › 수신 거부 (one screen for it). */
export function SuppressionsSection() {
  const { t } = useT();
  return (
    <SectionFrame title={t('settings.section.suppressions')}>
      <Card title={t('settings.suppressions.where')} description={t('settings.suppressions.fact')}>
        <div>
          <Link to={paths.lists()} className={buttonClasses('secondary', 'md')}>
            <BookUser size={16} strokeWidth={1.75} aria-hidden />
            {t('settings.suppressions.open')}
          </Link>
        </div>
      </Card>
    </SectionFrame>
  );
}
