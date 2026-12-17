import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Send } from 'lucide-react';
import type { ListSummary, SenderOption, Settings, TemplateSummary } from '@email-blast/api';
import { EmptyState, ErrorState, PageHeader, Skeleton, buttonClasses } from '../../components/ui';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { Composer } from './Composer';
import { initialForm } from './form';

interface Loaded {
  settings: Settings;
  senders: SenderOption[];
  templates: TemplateSummary[];
  lists: ListSummary[];
}

/** `/bulk` (`?template=<id>&list=<id>` preselect): bulk send in numbered sections with a fixed summary. */
export function BulkPage() {
  const { t } = useT();
  const settings = useQuery(() => api.settings(), []);
  const rest = useQuery(() => Promise.all([api.senders(), api.templates(), api.lists()]), []);
  const error = settings.error ?? rest.error;
  const data: Loaded | undefined =
    settings.data && rest.data ? { settings: settings.data, senders: rest.data[0], templates: rest.data[1], lists: rest.data[2] } : undefined;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader
        title={t('bulk.title')}
        subtitle={data && data.settings.sending.mode !== 'none' ? t('bulk.mode', { mode: data.settings.sending.mode === 'resend' ? 'Resend' : 'Cloudflare' }) : null}
        actions={
          data && data.settings.sending.mode !== 'none' ? (
            <Link to={paths.settings('sending')} className={buttonClasses('ghost', 'sm')}>
              {t('settings.link.sending')}
            </Link>
          ) : null
        }
      />
      {error ? (
        <ErrorState
          title={t('bulk.loadError')}
          error={error}
          onRetry={() => {
            settings.retry();
            rest.retry();
          }}
          className="flex-1"
        />
      ) : !data ? (
        <div aria-busy className="flex flex-1 gap-block p-section">
          <div className="flex flex-1 flex-col gap-block">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-32 w-full rounded-card" />
            ))}
          </div>
          <Skeleton className="h-64 w-[320px] rounded-card" />
        </div>
      ) : data.settings.sending.mode === 'none' ? (
        <EmptyState
          icon={Send}
          title={t('alert.sending_not_configured.title')}
          action={
            <Link to={paths.settings('sending')} className={buttonClasses('primary')}>
              {t('alert.sending_not_configured.action')}
            </Link>
          }
          className="flex-1"
        />
      ) : (
        <Loaded data={data} onSettingsStale={settings.retry} />
      )}
    </div>
  );
}

function Loaded({ data, onSettingsStale }: { data: Loaded; onSettingsStale: () => void }) {
  const [params] = useSearchParams();
  // The first values only: later settings reloads (limits read again) must not reset what the person typed.
  const [initial] = useState(() => initialForm(data, params.get('template'), params.get('list')));
  return <Composer {...data} initial={initial} onSettingsStale={onSettingsStale} />;
}
