import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { ErrorState, PageHeader, Skeleton } from '../../components/ui';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { Composer } from './Composer';
import { EMPTY, fromDraft } from './model';

export { Composer, type ComposerProps } from './Composer';
export { DraftAuthor, DraftPane } from './DraftPane';
export { originalOf, replyMail, type ReplyMode } from './model';
export { ProblemLine } from './ProblemLine';

/** /compose: a new mail, or `?draft=<id>` to continue a saved one. */
export function ComposePage() {
  const { t } = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const draftId = params.get('draft');
  const draft = useQuery(draftId ? () => api.getDraft(draftId) : null, [draftId]);

  const leave = () => {
    // Back to where the person came from; a cold start goes to the inbox.
    if (location.key !== 'default') navigate(-1);
    else navigate(paths.mail());
  };

  if (draftId && !draft.data) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <PageHeader title={t('compose.title')} />
        {draft.error ? (
          <ErrorState title={t('compose.loadFailed')} error={draft.error} onRetry={draft.retry} className="flex-1" />
        ) : (
          <div className="mx-auto flex w-full max-w-[880px] flex-col gap-control px-section py-block" aria-busy="true">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        )}
      </div>
    );
  }

  // A draft waiting for approval or already sent opens in the drafts folder (read-only there).
  if (draft.data && draft.data.status !== 'draft') return <Navigate to={paths.mail('drafts', draft.data.id)} replace />;

  return (
    <Composer
      key={draftId ?? 'new'}
      layout="page"
      title={t('compose.title')}
      initial={draft.data ? fromDraft(draft.data) : EMPTY}
      onClose={leave}
      onDiscarded={leave}
      onSent={(r) => navigate(paths.mail('sent', r?.message.id), { replace: true })}
    />
  );
}
