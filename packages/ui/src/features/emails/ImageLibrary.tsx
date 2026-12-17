import { useState } from 'react';
import { ImageOff, Trash2 } from 'lucide-react';
import { ApiError, ASSET_LIMITS, type AssetEntry, type AssetUse } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, IconButton, Skeleton, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { dateTime, fileSize } from '../../lib/format';
import { useT, type Key, type T } from '../../lib/i18n';
import { usePaged } from '../../lib/paged';

/** The cause phrase for a refused upload: a full image storage points to the library, anything else as usual. */
export function uploadErrorKey(e: unknown): Key {
  return e instanceof ApiError && e.code === 'rate_limited' ? 'emails.image.full' : errorKey(e);
}

const USE_KINDS: AssetUse['kind'][] = ['template', 'draft', 'send', 'signature'];

/** What uses an image, counted by kind: '사용 중 · 이메일 1 · 임시보관함 1 · 단체 발송 1 · 서명 1'. */
export function usedByLine(usedBy: AssetUse[], t: T): string {
  const parts = USE_KINDS.map((k) => [k, usedBy.filter((u) => u.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => t(`emails.library.usedBy.${k}`, { n }));
  return t('emails.library.usedBy', { items: parts.join(t('emails.library.usedBy.sep')) });
}

/**
 * Every image hosted for emails (newest first, 50 a page): size, date, what uses it (emails, drafts, bulk sends, signatures), and
 * delete (asked first: sent mail that shows the image loses it). `onPick` (the Studio image picker) adds a button
 * that puts the image's address in the email.
 */
export function ImageLibrary({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick?: (asset: AssetEntry) => void }) {
  const { t, lang } = useT();
  const toast = useToast();
  const images = usePaged(open ? (cursor) => api.assets({ cursor }) : null, [], { key: (a) => a.id });
  const [deleting, setDeleting] = useState<AssetEntry | null>(null);

  let body;
  if (images.error) {
    body = <ErrorState title={t('emails.library.loadError')} error={images.error} onRetry={images.retry} />;
  } else if (images.items === undefined) {
    body = (
      <div aria-busy className="grid grid-cols-3 gap-control">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-36 w-full rounded-control" />
        ))}
      </div>
    );
  } else if (images.items.length === 0) {
    body = <EmptyState icon={ImageOff} title={t('emails.library.empty')} description={t('emails.library.emptyHint')} />;
  } else {
    body = (
      <div className="flex flex-col gap-control">
        <ul aria-label={t('emails.library.title')} className="grid grid-cols-3 gap-control">
          {images.items.map((a) => (
            <li key={a.id} className="flex min-w-0 flex-col overflow-hidden rounded-control border border-border-default">
              <div className="flex h-24 items-center justify-center bg-bg-subtle">
                <img src={a.url} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
              </div>
              <div className="flex min-w-0 flex-col gap-hair px-inline py-tight text-caption">
                <div className="flex items-center gap-tight">
                  <span className="truncate font-medium text-text-primary">{fileSize(a.size, lang)}</span>
                  {a.inUse ? (
                    <span title={usedByLine(a.usedBy, t)}>
                      <Badge tone="accent">{t('emails.library.inUse')}</Badge>
                    </span>
                  ) : null}
                </div>
                <span className="truncate text-text-muted">{dateTime(a.createdAt, lang)}</span>
              </div>
              <div className="mt-auto flex items-center gap-tight border-t border-border-default px-inline py-tight">
                {onPick ? (
                  <Button size="sm" onClick={() => onPick(a)}>
                    {t('emails.library.use')}
                  </Button>
                ) : null}
                <span className="flex-1" />
                <IconButton icon={Trash2} label={t('emails.library.delete')} size="sm" onClick={() => setDeleting(a)} />
              </div>
            </li>
          ))}
        </ul>
        {images.moreError ? <ErrorState inline title={t('common.loadFailed')} error={images.moreError} onRetry={images.loadMore} /> : null}
        {images.hasMore ? (
          <div className="flex justify-center">
            <Button size="sm" onClick={images.loadMore} loading={images.loadingMore}>
              {t('emails.library.more')}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        size="lg"
        title={t('emails.library.title')}
        description={t('emails.library.caps', { count: ASSET_LIMITS.count, mb: ASSET_LIMITS.totalBytes / 1024 / 1024 })}
        footer={<Button onClick={onClose}>{t('common.close')}</Button>}
      >
        <div className="max-h-[60vh] overflow-y-auto">{body}</div>
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={t('emails.library.deleteTitle')}
        description={t('emails.library.deleteFact')}
        confirmLabel={t('emails.library.delete')}
        onConfirm={async () => {
          const a = deleting!;
          await api.deleteAsset(a.id);
          images.set((list) => list.filter((x) => x.id !== a.id));
          toast({ tone: 'success', message: t('emails.library.deleted') });
        }}
      >
        {deleting?.inUse ? <p className="text-body-sm text-status-warning">{usedByLine(deleting.usedBy, t)}</p> : null}
      </ConfirmDialog>
    </>
  );
}
