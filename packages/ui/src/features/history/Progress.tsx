import type { SendSummary } from '@email-blast/api';
import { cx } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { count } from '../../lib/format';
import { processed } from './status';

/** Processed (sent, failed, skipped) out of all recipients, as a bar and numbers. */
export function Progress({ send, wide = false }: { send: Pick<SendSummary, 'counts' | 'status'>; wide?: boolean }) {
  const { t, lang } = useT();
  const done = processed(send);
  const total = send.counts.total;
  const share = total > 0 ? done / total : 0;
  return (
    <div className="flex min-w-0 items-center gap-inline">
      <div
        role="progressbar"
        aria-label={t('history.progressLabel', { done: count(done, lang), total: count(total, lang) })}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className={cx('h-1.5 shrink-0 overflow-hidden rounded-pill bg-bg-sidebar', wide ? 'w-[240px]' : 'w-[80px]')}
      >
        <div
          className={cx('h-full rounded-pill', send.status === 'failed' ? 'bg-status-error' : send.status === 'paused' ? 'bg-status-warning' : 'bg-accent-default')}
          style={{ width: `${share * 100}%` }}
        />
      </div>
      <span className="truncate text-caption text-text-muted">{t('history.progress', { done: count(done, lang), total: count(total, lang) })}</span>
    </div>
  );
}
