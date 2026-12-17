import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Sparkles } from 'lucide-react';
import type { AiTarget } from '@email-blast/api';
import { EmptyState, ErrorState, PageHeader, Skeleton, Tabs, buttonClasses } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { paths } from '../../lib/routes';
import { useAiAccess, type AiAccess } from '../mail/ai';
import { Briefings } from './Briefings';
import { Chat } from './Chat';
import { Usage } from './Usage';

const TABS = ['chat', 'usage', 'briefings'] as const;
type Tab = (typeof TABS)[number];

/** `/ai` (`?tab=usage|briefings`): chat with tools and approval cards, AI usage against the budget, briefings. */
export function AiPage() {
  const { t } = useT();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const tab: Tab = TABS.find((x) => x === asked) ?? 'chat';

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader title={t('ai.title')} />
      <Tabs
        label={t('ai.tabs')}
        value={tab}
        onChange={(next) => setParams(next === 'chat' ? {} : { tab: next }, { replace: true })}
        items={TABS.map((id) => ({ id, label: t(`ai.tab.${id}`) }))}
        className="flex min-h-0 flex-1 flex-col px-section pt-control [&>[role=tabpanel]]:flex [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1 [&>[role=tabpanel]]:flex-col [&>[role=tabpanel]]:pb-block"
      >
        {tab === 'chat' ? (
          <ChatTab />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[880px] pb-section">{tab === 'usage' ? <Usage /> : <Briefings />}</div>
          </div>
        )}
      </Tabs>
    </div>
  );
}

/** The chat runs through the Worker's API key (via the host) or the person's local CLI, as Settings › AI chose. */
function ChatTab() {
  const { t } = useT();
  const access = useAiAccess();
  if (access.error) return <ErrorState title={t('mail.ai.checkFailed')} error={access.error} onRetry={access.retry} className="flex-1" />;
  if (!access.data) {
    return (
      <div aria-busy className="flex flex-1 flex-col gap-block">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="min-h-0 w-full flex-1 rounded-card" />
        <Skeleton className="h-20 w-full" />
      </div>
    );
  }
  if (access.data.kind === 'none') {
    return (
      <EmptyState
        icon={Sparkles}
        title={t('ai.none.title')}
        description={t('ai.none.hint')}
        action={
          <Link to={paths.settings('ai')} className={buttonClasses('primary')}>
            {t('ai.none.action')}
          </Link>
        }
        className="flex-1"
      />
    );
  }
  return <Connected access={access.data} />;
}

function Connected({ access }: { access: Exclude<AiAccess, { kind: 'none' }> }) {
  const { t } = useT();
  const cli = access.kind === 'host' ? access.cli : undefined;
  const target = useMemo<AiTarget>(() => (access.kind === 'worker' ? { via: 'api' } : { via: 'cli', ...(cli ? { cli } : {}) }), [access.kind, cli]);
  const label = access.kind === 'worker' ? t('ai.chat.via.api') : cli ? t(`ai.chat.via.${cli}`) : t('ai.chat.via.cli');
  return <Chat key={`${target.via}:${cli ?? ''}`} target={target} viaLabel={label} />;
}
