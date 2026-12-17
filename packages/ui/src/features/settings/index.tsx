import type { ComponentType } from 'react';
import { Navigate, NavLink, useParams } from 'react-router';
import { cx } from '../../components/ui';
import { useT, type Key } from '../../lib/i18n';
import { isSettingsSection, paths, type SettingsSection } from '../../lib/routes';
import { useMailMeta } from '../mail/mailbox';
import { SettingsProvider } from './data';
import { AccountSection, SuppressionsSection } from './sections/Account';
import { AddressesSection } from './sections/Addresses';
import { AgentsSection } from './sections/Agents';
import { AiSection } from './sections/Ai';
import { BrandSection } from './sections/Brand';
import { DevicesSection } from './sections/Devices';
import { DomainsSection } from './sections/Domains';
import { GeneralSection } from './sections/General';
import { LabelsSection } from './sections/Labels';
import { NotificationsSection } from './sections/Notifications';
import { SendingSection } from './sections/Sending';
import { SignaturesSection } from './sections/Signatures';

export const SECTION: Record<SettingsSection, { label: Key; view: ComponentType }> = {
  workspace: { label: 'settings.section.workspace', view: GeneralSection },
  brand: { label: 'settings.section.brand', view: BrandSection },
  domains: { label: 'settings.section.domains', view: DomainsSection },
  addresses: { label: 'settings.section.addresses', view: AddressesSection },
  sending: { label: 'settings.section.sending', view: SendingSection },
  signatures: { label: 'settings.section.signatures', view: SignaturesSection },
  labels: { label: 'settings.section.labels', view: LabelsSection },
  suppressions: { label: 'settings.section.suppressions', view: SuppressionsSection },
  ai: { label: 'settings.section.ai', view: AiSection },
  notifications: { label: 'settings.section.notifications', view: NotificationsSection },
  agents: { label: 'settings.section.agents', view: AgentsSection },
  devices: { label: 'settings.section.devices', view: DevicesSection },
  account: { label: 'settings.section.account', view: AccountSection },
};

/** The left list, grouped. Every SETTINGS_SECTIONS entry appears once (settings test). */
export const GROUPS: { label: Key; sections: SettingsSection[] }[] = [
  { label: 'settings.group.workspace', sections: ['workspace', 'brand'] },
  { label: 'settings.group.mail', sections: ['domains', 'addresses', 'sending', 'signatures', 'labels', 'suppressions'] },
  { label: 'settings.group.connections', sections: ['ai', 'notifications', 'agents', 'devices'] },
  { label: 'settings.group.account', sections: ['account'] },
];

/** /settings/:section — the section list on the left, one section on the right; each section saves on its own. */
export function SettingsPage() {
  const { t } = useT();
  const { section } = useParams();
  const { settings } = useMailMeta();
  if (!isSettingsSection(section)) return <Navigate to={paths.settings()} replace />;
  const View = SECTION[section].view;

  return (
    <SettingsProvider shared={settings}>
      <div className="flex min-h-0 flex-1">
        <nav aria-label={t('settings.title')} className="flex w-[200px] shrink-0 flex-col gap-block overflow-y-auto border-r border-border-default px-control py-block">
          <h1 className="px-inline text-heading-1 font-semibold">{t('settings.title')}</h1>
          {GROUPS.map((g) => (
            <div key={g.label} className="flex flex-col gap-hair">
              {/* A group of one (계정) needs no heading repeating its only item. */}
              {g.sections.length > 1 ? <span className="px-inline pb-tight text-caption font-medium text-text-muted">{t(g.label)}</span> : null}
              {g.sections.map((s) => (
                <NavLink
                  key={s}
                  to={paths.settings(s)}
                  className={({ isActive }) =>
                    cx('flex h-8 items-center rounded-control px-inline text-label', isActive ? 'bg-bg-selected font-medium text-text-primary' : 'text-text-muted hover:bg-bg-subtle hover:text-text-primary')
                  }
                >
                  {t(SECTION[s].label)}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        {/* A stable scrollbar gutter: the column does not shift between short and long sections. */}
        <div className="min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div className="mx-auto max-w-[760px] px-section">
            <View key={section} />
          </div>
        </div>
      </div>
    </SettingsProvider>
  );
}
