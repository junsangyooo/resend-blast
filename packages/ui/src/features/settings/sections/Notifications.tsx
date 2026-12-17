import type { Settings } from '@email-blast/api';
import { Field, Switch } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useT, type Key } from '../../../lib/i18n';
import { useQuery } from '../../../lib/query';
import { DiscordConnect, TelegramConnect } from '../connect/Chat';
import { useSettingsData } from '../data';
import { useSectionForm } from '../form';
import { Card, FormBody, SaveBar, SectionFrame, StatusLine } from '../parts';
import { AddressPicker } from './Ai';
import { SectionPending } from './Loading';

type Kinds = Settings['notify']['kinds'];

export interface NotifyForm {
  kinds: Kinds;
  approvals: boolean;
  mailAddresses: string[];
}

const KINDS: { kind: keyof Kinds; label: Key; fact: Key }[] = [
  { kind: 'mail', label: 'settings.notify.kind.mail', fact: 'settings.notify.kind.mailFact' },
  { kind: 'briefing', label: 'settings.notify.kind.briefing', fact: 'settings.notify.kind.briefingFact' },
  { kind: 'alerts', label: 'settings.notify.kind.alerts', fact: 'settings.notify.kind.alertsFact' },
  { kind: 'sends', label: 'settings.notify.kind.sends', fact: 'settings.notify.kind.sendsFact' },
  { kind: 'approvals', label: 'settings.notify.kind.approvals', fact: 'settings.notify.kind.approvalsFact' },
];

/**
 * 알림: the Telegram and Discord connections first (without one, notices stay inside the app), then what is
 * announced, approval buttons and new-mail addresses.
 */
export function NotificationsSection() {
  const { t } = useT();
  const { settings, patch, connections } = useSettingsData();
  const c = connections.data;
  const noChannel = c ? !c.telegram.connected && !c.discord.connected : false;
  const addresses = useQuery(() => api.addresses(), []);
  const source = settings.data ? { kinds: settings.data.notify.kinds, approvals: settings.data.notify.approvals, mailAddresses: settings.data.notify.mailAddresses } : undefined;
  const form = useSectionForm<NotifyForm>(source, (d) => patch({ notify: { kinds: d.kinds, approvals: d.approvals, mailAddresses: d.mailAddresses } }));
  const d = form.draft;

  return (
    <SectionFrame title={t('settings.section.notifications')} description={t('settings.notify.description')} actions={d ? <SaveBar form={form} /> : null}>
      {noChannel ? <StatusLine tone="muted">{t('settings.notify.noChannel')}</StatusLine> : null}
      <TelegramConnect />
      <DiscordConnect />
      {!d ? (
        <SectionPending query={settings} rows={4} />
      ) : (
        <FormBody onSubmit={() => void form.submit()}>
          <Card title={t('settings.notify.kinds')}>
            {KINDS.map((k) => (
              <Switch key={k.kind} checked={d.kinds[k.kind]} onChange={(v) => form.set({ kinds: { ...d.kinds, [k.kind]: v } })} label={t(k.label)} description={t(k.fact)} />
            ))}
          </Card>
          <Card title={t('settings.notify.approvals')}>
            <Switch checked={d.approvals} onChange={(v) => form.set({ approvals: v })} label={t('settings.notify.approvalsLabel')} description={t('settings.notify.approvalsFact')} />
          </Card>
          <Field label={t('settings.notify.mailAddresses')}>
            <AddressPicker
              value={d.mailAddresses}
              onChange={(v) => form.set({ mailAddresses: v })}
              addresses={addresses.data}
              error={addresses.error}
              onRetry={addresses.retry}
              allLabel={t('settings.addresses.all')}
            />
          </Field>
        </FormBody>
      )}
    </SectionFrame>
  );
}
