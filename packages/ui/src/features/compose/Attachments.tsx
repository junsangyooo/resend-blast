import { FileText, Mail, X } from 'lucide-react';
import { COMPOSE_LIMITS } from '@email-blast/api';
import { cx } from '../../components/ui';
import { fileSize } from '../../lib/format';
import { useT } from '../../lib/i18n';
import type { FileUsage, PendingFile } from './model';

interface Props {
  files: PendingFile[];
  onRemove: (id: string) => void;
  /** The original a forward carries as an .eml file. */
  forwarded: { subject: string; size: number } | null;
  usage: FileUsage;
  disabled?: boolean;
}

/** Picked files, the forwarded original, and how much of the 10 MB / 32 files the mail uses. */
export function Attachments({ files, onRemove, forwarded, usage, disabled }: Props) {
  const { t, lang } = useT();
  if (!files.length && !forwarded) return null;
  const overBytes = usage.bytes > COMPOSE_LIMITS.attachmentBytes;
  const overCount = usage.count > COMPOSE_LIMITS.attachments;
  const ratio = Math.min(1, usage.bytes / COMPOSE_LIMITS.attachmentBytes);
  const limit = fileSize(COMPOSE_LIMITS.attachmentBytes, lang);
  return (
    <div className="flex flex-col gap-inline">
      <ul aria-label={t('compose.files.label')} className="flex flex-wrap gap-inline">
        {forwarded ? (
          <li className="flex h-9 max-w-[280px] items-center gap-inline rounded-card border border-border-default bg-bg-subtle px-control">
            <Mail size={16} strokeWidth={1.5} className="shrink-0 text-icon-default" aria-hidden />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-label font-medium">{forwarded.subject || t('compose.files.original')}</span>
              <span className="text-caption text-text-muted">{t('compose.files.originalSize', { size: fileSize(forwarded.size, lang) })}</span>
            </span>
          </li>
        ) : null}
        {files.map((f) => {
          const big = f.file.size > COMPOSE_LIMITS.attachmentBytes;
          return (
            <li
              key={f.id}
              className={cx(
                'flex h-9 max-w-[280px] items-center gap-inline rounded-card border pr-tight pl-control',
                big ? 'border-status-error' : 'border-border-default bg-bg-subtle',
              )}
            >
              <FileText size={16} strokeWidth={1.5} className="shrink-0 text-icon-default" aria-hidden />
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate text-label font-medium">{f.file.name}</span>
                <span className={cx('text-caption', big ? 'text-status-error' : 'text-text-muted')}>{fileSize(f.file.size, lang)}</span>
              </span>
              <button
                type="button"
                disabled={disabled}
                aria-label={t('compose.files.remove', { name: f.file.name })}
                onClick={() => onRemove(f.id)}
                className="flex size-6 shrink-0 items-center justify-center rounded-control text-icon-default hover:bg-bg-sidebar"
              >
                <X size={14} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-control">
        <div
          role="meter"
          aria-label={t('compose.files.usage')}
          aria-valuemin={0}
          aria-valuemax={COMPOSE_LIMITS.attachmentBytes}
          aria-valuenow={Math.min(usage.bytes, COMPOSE_LIMITS.attachmentBytes)}
          aria-valuetext={`${fileSize(usage.bytes, lang)} / ${limit}`}
          className="h-1.5 w-40 overflow-hidden rounded-pill bg-bg-sidebar"
        >
          <div className={cx('h-full rounded-pill', overBytes ? 'bg-status-error' : 'bg-accent-default')} style={{ width: `${ratio * 100}%` }} />
        </div>
        <span className={cx('text-caption', overBytes || overCount ? 'text-status-error' : 'text-text-muted')}>
          {t('compose.files.summary', { used: fileSize(usage.bytes, lang), limit, n: usage.count, max: COMPOSE_LIMITS.attachments })}
        </span>
      </div>
    </div>
  );
}
