import type { ReactNode } from 'react';
import type { MessageSummary } from '@email-blast/api';
import { Bookmark, BookmarkPlus, Paperclip, Search, Send, X } from 'lucide-react';
import { Badge, Button, Chip, EmptyState, ErrorState, Input, Skeleton, cx } from '../../components/ui';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { initial, listTime } from '../../lib/format';
import { authFailed } from './headers';
import { CHIP_KEYS, NO_SEARCH, conditionCount, hasSearch, type ChipKey, type SearchFilters } from './filters';
import { LabelChips, LabelDot, LabelPicker } from './labels';
import { useMailMeta } from './mailbox';
import { SearchPanel } from './search';

export interface ListPage {
  items: MessageSummary[] | undefined;
  error: unknown;
  onRetry: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  /** Failure of the last "Load more". */
  moreError: unknown;
  onMore: () => void;
}

interface Props extends ListPage {
  title: string;
  subtitle: string;
  /** The saved filter open right now: its name shows in the header in place of the scope. */
  savedName: string | null;
  filtered: boolean;
  /** Show this row's full received-at address (several domains shown together, or `hello@` of two domains). */
  fullAddress: (m: MessageSummary) => boolean;
  /** Mail a body search or the attachments chip left out because no client has parsed it yet, and the fix. */
  unparsed: { n: number; parsing: boolean; onParse: () => void } | null;
  /** Folder actions beside the filter button ('Empty trash'). */
  actions?: ReactNode;
  selectedId: string | null;
  /** The search box text (goes into the URL after a short pause). */
  text: string;
  onText: (q: string) => void;
  /** Conditions in the URL. */
  search: SearchFilters;
  onSearch: (s: SearchFilters) => void;
  onSaveFilter: () => void;
  onSelect: (m: MessageSummary) => void;
  onLabels: (m: MessageSummary, labelIds: string[]) => Promise<void>;
}

const CHIP_LABEL = { unread: 'mail.chip.unread', attachments: 'mail.chip.attachments', unreplied: 'mail.chip.unreplied' } as const;

function Row({ m, selected, full, onSelect, onLabels }: { m: MessageSummary; selected: boolean; full: boolean; onSelect: () => void; onLabels: (ids: string[]) => Promise<void> }) {
  const { t, lang } = useT();
  const sender = m.direction === 'out' ? m.counterparty : m.from.name || m.from.address;
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? 'true' : undefined}
        className={cx('flex w-full gap-control border-b border-border-default px-block py-control text-left', selected ? 'bg-bg-selected' : 'hover:bg-bg-subtle')}
      >
        <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-pill border border-border-default bg-bg-subtle text-label font-medium text-text-muted">
          {initial(m.from.name, m.from.address)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-hair">
          <span className="flex h-[22px] items-center gap-inline">
            {!m.read ? <span className="size-2 shrink-0 rounded-pill bg-accent-default" role="img" aria-label={t('mail.chip.unread')} /> : null}
            <span className={cx('min-w-0 flex-1 truncate text-body-strong', m.read ? 'font-medium' : 'font-semibold')}>{sender}</span>
            <Badge className="max-w-[45%] py-hair">{full ? m.ourAddress : `${m.ourLocalPart}@`}</Badge>
            <span className="shrink-0 text-caption text-text-muted">{listTime(m.date, lang, t('mail.time.yesterday'))}</span>
          </span>
          <span className="flex items-center gap-tight">
            <span className="min-w-0 flex-1 truncate text-body-sm">{m.subject || '—'}</span>
            {m.sendId ? <Badge>{t('mail.tag.bulkReply')}</Badge> : null}
            {authFailed(m.auth) ? <Badge tone="error">{t('mail.reader.authFail')}</Badge> : null}
            {m.hasAttachments ? <Paperclip size={14} strokeWidth={1.75} className="shrink-0 text-icon-default" aria-label={t('mail.chip.attachments')} /> : null}
          </span>
          <span className="truncate text-caption text-text-muted">{m.preview ?? ' '}</span>
          <LabelChips ids={m.labelIds} className="pt-hair" />
        </span>
      </button>
      {/* Beside the row button (never inside it): visible on hover, focus or when the panel is open. */}
      <LabelPicker
        selected={m.labelIds}
        onChange={onLabels}
        className="absolute right-block bottom-tight rounded-control bg-bg-default opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100"
      />
    </li>
  );
}

function RowSkeleton() {
  return (
    <li className="flex gap-control border-b border-border-default px-block py-control">
      <Skeleton className="size-8 rounded-pill" />
      <span className="flex flex-1 flex-col gap-tight py-hair">
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
      </span>
    </li>
  );
}

export function MessageList(p: Props) {
  const { t } = useT();
  const { labels } = useMailMeta();
  const toggle = (k: ChipKey) => (on: boolean) => p.onSearch({ ...p.search, [k]: on });
  const label = p.search.labelId ? labels.data?.find((l) => l.id === p.search.labelId) : undefined;
  const conditions = conditionCount(p.search);
  return (
    <section aria-label={p.title} className="flex h-full w-[var(--width-list)] shrink-0 flex-col border-r border-border-default">
      <header className="flex flex-col gap-control border-b border-border-default p-block">
        <div className="flex items-center justify-between gap-inline">
          <h1 className="flex min-w-0 items-baseline gap-inline">
            <span className="shrink-0 text-heading-2 font-semibold">{p.title}</span>
            {p.savedName ? (
              <span className="inline-flex min-w-0 items-center gap-hair text-caption font-medium text-accent-hover">
                <Bookmark size={12} strokeWidth={2} aria-hidden className="shrink-0" />
                <span className="truncate">{p.savedName}</span>
              </span>
            ) : (
              <span className="truncate text-caption text-text-muted">{p.subtitle}</span>
            )}
          </h1>
          <div className="flex shrink-0 items-center gap-tight">
            {p.actions}
            <SearchPanel value={p.search} onApply={p.onSearch} />
          </div>
        </div>
        <Input type="search" icon={Search} value={p.text} onChange={(e) => p.onText(e.target.value)} placeholder={t('mail.list.search')} aria-label={t('mail.list.search')} subtle />
        <div className="flex flex-wrap gap-inline">
          {CHIP_KEYS.map((k) => (
            <Chip key={k} pressed={p.search[k]} onPressedChange={toggle(k)} icon={k === 'attachments' ? Paperclip : undefined}>
              {t(CHIP_LABEL[k])}
            </Chip>
          ))}
        </div>
        {hasSearch(p.search) ? (
          <div className="flex flex-wrap items-center gap-tight text-caption text-text-muted">
            {p.search.sendId ? <SendChip id={p.search.sendId} onRemove={() => p.onSearch({ ...p.search, sendId: null })} /> : null}
            {label ? (
              <span className="inline-flex max-w-full items-center gap-tight rounded-pill border border-border-default py-hair pr-hair pl-inline text-text-primary">
                <LabelDot color={label.color} />
                <span className="truncate">{label.name}</span>
                <button
                  type="button"
                  onClick={() => p.onSearch({ ...p.search, labelId: null })}
                  aria-label={t('mail.search.labelRemove', { name: label.name })}
                  className="flex size-5 shrink-0 items-center justify-center rounded-pill hover:bg-bg-subtle"
                >
                  <X size={12} strokeWidth={2} aria-hidden />
                </button>
              </span>
            ) : null}
            <span>{t('mail.search.active', { n: conditions })}</span>
            <span className="ml-auto flex items-center gap-tight">
              {p.savedName ? null : (
                <Button size="sm" variant="ghost" icon={BookmarkPlus} onClick={p.onSaveFilter}>
                  {t('mail.saved.save')}
                </Button>
              )}
              <Button size="sm" variant="ghost" icon={X} onClick={() => p.onSearch(NO_SEARCH)}>
                {t('mail.search.clear')}
              </Button>
            </span>
          </div>
        ) : null}
        {p.unparsed ? (
          <div className="flex items-center gap-tight text-caption text-text-muted">
            <span className="min-w-0 flex-1">{t('mail.list.unparsed', { n: p.unparsed.n })}</span>
            <Button size="sm" variant="ghost" onClick={p.unparsed.onParse} loading={p.unparsed.parsing}>
              {t('mail.list.parse')}
            </Button>
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {p.items === undefined ? (
          p.error ? (
            <ErrorState title={t('mail.list.loadError')} error={p.error} onRetry={p.onRetry} />
          ) : (
            <ul aria-busy="true" aria-label={t('common.loading')}>
              <RowSkeleton />
              <RowSkeleton />
              <RowSkeleton />
            </ul>
          )
        ) : p.items.length === 0 && !p.error ? (
          <EmptyState
            title={p.filtered ? t('mail.list.emptyFiltered') : t('mail.list.empty')}
            action={
              hasSearch(p.search) ? (
                <Button size="sm" icon={X} onClick={() => p.onSearch(NO_SEARCH)}>
                  {t('mail.search.clear')}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul>
            {p.items.map((m) => (
              <Row key={m.id} m={m} selected={m.id === p.selectedId} full={p.fullAddress(m)} onSelect={() => p.onSelect(m)} onLabels={(ids) => p.onLabels(m, ids)} />
            ))}
            {p.error ? (
              <li className="p-block">
                <ErrorState inline title={t('mail.list.loadError')} error={p.error} onRetry={p.onRetry} />
              </li>
            ) : null}
            {p.moreError ? (
              <li className="p-block">
                <ErrorState inline title={t('mail.list.loadError')} error={p.moreError} onRetry={p.onMore} />
              </li>
            ) : p.hasMore ? (
              <li className="p-block">
                <Button className="w-full" onClick={p.onMore} loading={p.loadingMore}>
                  {t('mail.list.loadMore')}
                </Button>
              </li>
            ) : null}
          </ul>
        )}
      </div>
    </section>
  );
}

/** "Replies to bulk send · <subject>", removable. The name is a nicety: without it the filter still applies. */
function SendChip({ id, onRemove }: { id: string; onRemove: () => void }) {
  const { t } = useT();
  const send = useQuery(() => api.getSend(id), [id]);
  const name = send.data ? send.data.subject || send.data.name : null;
  return (
    <span className="inline-flex max-w-full items-center gap-tight rounded-pill border border-accent-default/30 bg-bg-selected py-hair pr-hair pl-inline text-accent-hover">
      <Send size={12} strokeWidth={1.75} aria-hidden />
      <span className="truncate">{name ? t('mail.search.sendNamed', { name }) : t('mail.search.send')}</span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={t('mail.search.sendRemove')}
        className="flex size-5 shrink-0 items-center justify-center rounded-pill hover:bg-bg-default"
      >
        <X size={12} strokeWidth={2} aria-hidden />
      </button>
    </span>
  );
}
