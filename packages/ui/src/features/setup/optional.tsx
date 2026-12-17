import { useState, type ReactNode } from 'react';
import { ExternalLink, Send } from 'lucide-react';
import { ApiError, type SendingDomainStatus } from '@email-blast/api';
import { Button, RadioCards, Skeleton } from '../../components/ui';
import { host, openExternal } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT, type Key } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths, type SettingsSection } from '../../lib/routes';
import { AiConnect, PROVIDER_NAME } from '../settings/connect/Ai';
import { DiscordConnect, TelegramConnect } from '../settings/connect/Chat';
import { ResendConnect } from '../settings/connect/Resend';
import { useSettingsData } from '../settings/data';
import { Card, Facts, StatusLine } from '../settings/parts';
import { tokenListUrl, type WizardState } from './wizard';

type SendChoice = 'resend' | 'cloudflare' | 'later';

const SENDING_STATUS: Record<SendingDomainStatus['status'], Key> = {
  ready: 'setup.sending.cfReady',
  unconfigured: 'setup.sending.cfPending',
  unlocked: 'setup.sending.cfPending',
  misconfigured: 'setup.sending.cfMisconfigured',
};

/** 6 발송 방식: Resend key, or Cloudflare Email Sending for the setup domain, or not set (sending stays locked). */
export function SendingStep({ state }: { state: WizardState }) {
  const { t } = useT();
  const { settings, connections } = useSettingsData();
  const mode = settings.data?.sending.mode;
  const [choice, setChoice] = useState<SendChoice | null>(null);
  const picked: SendChoice = choice ?? (mode === 'resend' ? 'resend' : mode === 'cloudflare' ? 'cloudflare' : 'later');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<SendingDomainStatus | null>(null);
  const [error, setError] = useState<unknown>(null);

  const enable = async () => {
    if (!state.zoneId) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await host.enableCloudflareSending(state.zoneId));
      settings.retry();
      connections.retry();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (!settings.data && !settings.error) return <Skeleton className="h-32 w-full" />;
  const onboarded = status !== null || connections.data?.cloudflareSending.some((d) => d.domain === state.domain && d.enabled);

  return (
    <div className="flex flex-col gap-section">
      <RadioCards
        label={t('setup.step.sending')}
        value={picked}
        onChange={setChoice}
        items={[
          { value: 'resend', title: 'Resend', description: t('setup.sending.resendFact') },
          { value: 'cloudflare', title: t('setup.sending.cloudflare'), description: t('setup.sending.cloudflareFact') },
          { value: 'later', title: t('setup.sending.later'), description: t('setup.sending.laterFact') },
        ]}
      />
      {picked === 'resend' ? <ResendConnect /> : null}
      {picked === 'cloudflare' ? (
        <Card title={t('setup.sending.cloudflare')}>
          <Facts
            rows={[
              [t('setup.sending.freePlan'), t('setup.sending.freePlanFact')],
              [t('setup.sending.paidPlan'), t('setup.sending.paidPlanFact')],
            ]}
          />
          {onboarded ? (
            <StatusLine tone={status && status.status !== 'ready' ? 'warning' : 'success'}>
              {status ? t(SENDING_STATUS[status.status], { domain: state.domain ?? '' }) : t('setup.sending.cfOn', { domain: state.domain ?? '' })}
            </StatusLine>
          ) : (
            <div>
              <Button icon={Send} onClick={() => void enable()} loading={busy}>
                {t('setup.sending.cfEnable', { domain: state.domain ?? '' })}
              </Button>
            </div>
          )}
          {error instanceof ApiError && error.alert === 'cf_permission' ? (
            // The token check let a missing Email Sending permission pass: this is where it is needed.
            <StatusLine
              tone="error"
              action={
                <Button size="sm" icon={ExternalLink} onClick={() => openExternal(tokenListUrl(null))}>
                  {t('setup.run.editToken')}
                </Button>
              }
            >
              {t('setup.sending.needPermission')}
            </StatusLine>
          ) : error ? (
            <StatusLine tone="error">
              {t('setup.sending.cfFailed')} · {t(errorKey(error))}
            </StatusLine>
          ) : null}
        </Card>
      ) : null}
      {picked === 'later' ? <StatusLine tone="muted">{t('setup.sending.laterWhere')}</StatusLine> : null}
    </div>
  );
}

/** 7 AI 연결. */
export function AiStep() {
  const { t } = useT();
  return (
    <div className="flex flex-col gap-section">
      <AiConnect />
      <StatusLine tone="muted">{t('setup.ai.where')}</StatusLine>
    </div>
  );
}

/** 8 알림 연결. */
export function AlertsStep() {
  const { t } = useT();
  return (
    <div className="flex flex-col gap-section">
      <TelegramConnect />
      <DiscordConnect />
      <StatusLine tone="muted">{t('setup.alerts.where')}</StatusLine>
    </div>
  );
}

/** A done-screen value that is not set yet, with the button that opens its Settings section. */
function NotSet({ text, action }: { text: string; action: ReactNode }) {
  return (
    <span className="flex flex-wrap items-center gap-x-control gap-y-tight">
      <span className="text-text-muted">{text}</span>
      {action}
    </span>
  );
}

/**
 * Done: what was set up, other domains in the account, and the finish failure. Each "open" button finishes setup
 * and opens that Settings section (`onOpen` with its path).
 */
export function DoneStep({ state, tested, noReceiving, finishError, busy, onOpen }: { state: WizardState; tested: boolean; noReceiving: boolean; finishError: unknown; busy: boolean; onOpen: (to: string) => void }) {
  const { t } = useT();
  const { settings, connections } = useSettingsData();
  const options = useQuery(() => host.domainOptions(), []);
  const more = options.data?.filter((o) => o.name !== state.domain && (o.state === 'available' || o.state === 'other_mail')).length ?? 0;
  const s = settings.data;
  const c = connections.data;
  const notSet = t('setup.done.notSet');
  const chat = [c?.telegram.connected ? 'Telegram' : null, c?.discord.connected ? 'Discord' : null].filter(Boolean).join(' · ');
  const open = (label: Key, section: SettingsSection) => (
    <Button size="sm" onClick={() => onOpen(paths.settings(section))} disabled={busy}>
      {t(label)}
    </Button>
  );

  return (
    <div className="flex flex-col gap-section">
      <StatusLine tone="success">{t('setup.done.ready', { domain: state.domain ?? '' })}</StatusLine>
      <Card>
        <Facts
          rows={[
            [t('setup.step.domain'), state.domain ?? '—'],
            [t('setup.done.receiving'), noReceiving ? t('setup.done.noReceiving') : tested ? t('setup.done.tested') : t('setup.done.untested')],
            [
              t('setup.step.sending'),
              !s ? '…' : s.sending.mode === 'resend' ? 'Resend' : s.sending.mode === 'cloudflare' ? t('setup.sending.cloudflare') : <NotSet text={t('setup.done.sendingLocked')} action={open('setup.done.openSending', 'sending')} />,
            ],
            ['AI', !s ? '…' : s.ai.provider ? `${PROVIDER_NAME[s.ai.provider]} · ${s.ai.model ?? ''}` : <NotSet text={notSet} action={open('setup.done.openAi', 'ai')} />],
            [t('setup.done.alerts'), !c ? '…' : chat || <NotSet text={notSet} action={open('setup.done.openNotifications', 'notifications')} />],
          ]}
        />
      </Card>
      {more > 0 ? (
        <StatusLine tone="muted" action={open('setup.done.addDomain', 'domains')}>
          {t('setup.done.more', { n: more })}
        </StatusLine>
      ) : null}
      {finishError ? (
        <StatusLine tone="error">
          {t('setup.done.failed')} · {t(errorKey(finishError))}
        </StatusLine>
      ) : null}
    </div>
  );
}
