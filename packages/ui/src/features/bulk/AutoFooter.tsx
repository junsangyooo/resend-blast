import type { MailPurpose, Settings, Template } from '@email-blast/api';
import { addsUnsubFooter, footerOptions, unsubFooterLines } from '@email-blast/core/unsub-footer';
import { cx } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { useMailMeta } from '../mail/mailbox';

/**
 * The lines a send of this purpose adds after the email, greyed as the recipient reads them: the workspace
 * language, and for ad mail the sender line (company, address, contact). The words and the options come from the
 * same core helpers the Worker's send snapshot and test send use (preview == actual send). Nothing when the email
 * links %%UNSUB_URL%% itself, or its content or the settings are not loaded.
 */
export function AutoFooter({ purpose, template, className }: { purpose: MailPurpose; template: Pick<Template, 'html' | 'text'> | undefined; className?: string }) {
  const { settings } = useMailMeta();
  return <FooterLines purpose={purpose} template={template} settings={settings.data} className={className} />;
}

export function FooterLines({
  purpose,
  template,
  settings,
  className,
}: {
  purpose: MailPurpose;
  template: Pick<Template, 'html' | 'text'> | undefined;
  settings: Pick<Settings, 'workspace' | 'brand'> | undefined;
  className?: string;
}) {
  const { t } = useT();
  if (!template || !settings || !addsUnsubFooter(template)) return null;
  return (
    <div className={cx('flex flex-col gap-hair rounded-control border border-dashed border-border-default px-control py-inline', className)}>
      <span className="text-caption font-semibold text-text-muted">{t('bulk.footer.label')}</span>
      {unsubFooterLines(purpose, footerOptions(settings)).map((line) => (
        <span key={line} className="break-words text-caption text-text-muted">
          {line}
        </span>
      ))}
    </div>
  );
}
