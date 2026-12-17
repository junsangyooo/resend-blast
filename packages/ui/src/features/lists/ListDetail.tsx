import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { FileUp, MoreHorizontal, Pencil, Search, Trash2, UsersRound } from 'lucide-react';
import { SUPPRESSION_BATCH_MAX, type ListMember, type ListSummary, type SuppressionReason } from '@email-blast/api';
import { Badge, Button, EmptyState, ErrorState, IconButton, Input, Menu, PageHeader, Skeleton, Table, useToast } from '../../components/ui';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { usePaged } from '../../lib/paged';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { count, dateOnly } from '../../lib/format';
import { useDebounced } from '../../lib/useDebounced';
import { ImportDialog } from './ImportDialog';
import { ListNameDialog } from './ListNameDialog';
import { UPSERT_MAX } from './importMap';

const PAGE = 100;

/**
 * The suppressed ones among these (lower-case) addresses with their reason, for the badges next to members: one
 * lookup per SUPPRESSION_BATCH_MAX addresses, not one read per row.
 */
async function suppressedAmong(emails: string[]): Promise<Map<string, SuppressionReason>> {
  const out = new Map<string, SuppressionReason>();
  for (let i = 0; i < emails.length; i += SUPPRESSION_BATCH_MAX) {
    for (const s of await api.lookupSuppressions(emails.slice(i, i + SUPPRESSION_BATCH_MAX))) out.set(s.email.toLowerCase(), s.reason);
  }
  return out;
}

/**
 * Suppression badges for the member rows loaded so far (every loaded page): looked up again when more pages load,
 * the search changes or the rows reload. The last answer stays while a new one loads (no flicker on 'more'); a
 * failed lookup only hides the badges (sends check suppressions themselves).
 */
function useSuppressedMembers(rows: ListMember[] | undefined): Map<string, SuppressionReason> {
  const key = useMemo(() => [...new Set((rows ?? []).map((m) => m.email.toLowerCase()))].join('\n'), [rows]);
  const [found, setFound] = useState<Map<string, SuppressionReason>>(() => new Map());
  useEffect(() => {
    if (!key) return;
    let live = true;
    suppressedAmong(key.split('\n')).then(
      (m) => live && setFound(m),
      () => live && setFound(new Map()),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return found;
}

/** `/lists/:id`: the list's addresses with search, paging, select-and-remove, import, rename and delete. */
export function ListDetail({ id }: { id: string }) {
  const { t, lang } = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const lists = useQuery(() => api.lists(), []);
  const list = lists.data?.find((l) => l.id === id);
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim(), 300);
  const members = usePaged((cursor) => api.listMembers(id, { q: query || undefined, cursor, limit: PAGE }), [id, query], { key: (m) => m.email });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const suppressed = useSuppressedMembers(members.items);

  useEffect(() => setSelected(new Set()), [id, query]);

  const refreshed = (next: ListSummary) => {
    lists.set((all) => all?.map((l) => (l.id === next.id ? next : l)));
    members.retry();
  };
  const changed = (next: ListSummary) => {
    refreshed(next);
    setSelected(new Set());
  };

  if (lists.error) {
    return (
      <Frame>
        <PageHeader title={t('lists.title')} back={{ to: paths.lists() }} />
        <ErrorState title={t('lists.detail.loadError')} error={lists.error} onRetry={lists.retry} className="flex-1" />
      </Frame>
    );
  }
  if (lists.data && !list) {
    return (
      <Frame>
        <PageHeader title={t('lists.title')} back={{ to: paths.lists() }} />
        <EmptyState icon={UsersRound} title={t('common.error.notFound')} className="flex-1" />
      </Frame>
    );
  }

  const shown = members.items ?? [];
  const allShown = shown.length > 0 && shown.every((m) => selected.has(m.email));
  const toggle = (email: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(email)) next.delete(email);
      else next.add(email);
      return next;
    });
  const toggleAll = () => setSelected(allShown ? new Set() : new Set(shown.map((m) => m.email)));

  return (
    <Frame>
      <PageHeader
        back={{ to: paths.lists() }}
        title={list ? list.name : <Skeleton className="h-6 w-48" />}
        subtitle={list ? t('lists.count', { n: count(list.memberCount, lang) }) : null}
        actions={
          list ? (
            <>
              <Button variant="primary" icon={FileUp} onClick={() => setImporting(true)}>
                {t('lists.detail.import')}
              </Button>
              <Menu
                align="end"
                trigger={(p) => <IconButton {...p} icon={MoreHorizontal} label={t('lists.menu')} />}
                items={[
                  { id: 'rename', label: t('lists.rename'), icon: Pencil, onSelect: () => setRenaming(true) },
                  { id: 'delete', label: t('lists.delete'), icon: Trash2, danger: true, onSelect: () => setDeleting(true) },
                ]}
              />
            </>
          ) : null
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-block overflow-y-auto px-section py-block">
        <div className="flex min-h-8 items-center gap-inline">
          <Input
            icon={Search}
            size="sm"
            subtle
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('lists.detail.search')}
            aria-label={t('lists.detail.search')}
            className="w-[320px]"
          />
          {selected.size ? (
            <>
              <span className="ml-inline text-body-sm text-text-muted" aria-live="polite">
                {t('lists.selected', { n: count(selected.size, lang) })}
              </span>
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                {t('lists.clearSelection')}
              </Button>
              <Button size="sm" variant="danger" icon={Trash2} onClick={() => setRemoving(true)}>
                {t('lists.removeSelected')}
              </Button>
            </>
          ) : null}
        </div>

        {members.error ? (
          <ErrorState title={t('lists.detail.membersError')} error={members.error} onRetry={members.retry} />
        ) : members.items === undefined ? (
          <div aria-busy className="flex flex-col gap-inline">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          query ? (
            <EmptyState icon={Search} title={t('lists.detail.noMatch')} />
          ) : (
            <EmptyState
              icon={UsersRound}
              title={t('lists.detail.empty')}
              description={t('lists.detail.emptyHint')}
              action={
                <Button variant="primary" icon={FileUp} onClick={() => setImporting(true)} disabled={!list}>
                  {t('lists.detail.import')}
                </Button>
              }
            />
          )
        ) : (
          <>
            <Table<ListMember>
              label={list?.name ?? t('lists.title')}
              rows={shown}
              rowKey={(m) => m.email}
              selectedKey={null}
              columns={[
                {
                  key: 'select',
                  width: '40px',
                  header: <input type="checkbox" aria-label={t('lists.selectAll')} checked={allShown} onChange={toggleAll} className="size-4 accent-accent-default" />,
                  cell: (m) => (
                    <input
                      type="checkbox"
                      aria-label={t('lists.select', { email: m.email })}
                      checked={selected.has(m.email)}
                      onChange={() => toggle(m.email)}
                      className="size-4 accent-accent-default"
                    />
                  ),
                },
                {
                  key: 'email',
                  header: t('lists.col.email'),
                  cell: (m) => {
                    const reason = suppressed.get(m.email.toLowerCase());
                    return (
                      <span className="flex min-w-0 items-center gap-inline">
                        <span className="block max-w-[320px] truncate" title={m.email}>
                          {m.email}
                        </span>
                        {reason ? (
                          <span title={t('lists.member.suppressedTitle', { reason: t(`lists.sup.reason.${reason}`) })}>
                            <Badge tone={reason === 'complaint' ? 'error' : 'warning'}>{t('lists.member.suppressed')}</Badge>
                          </span>
                        ) : null}
                      </span>
                    );
                  },
                },
                {
                  key: 'name',
                  header: t('lists.col.memberName'),
                  width: '180px',
                  cell: (m) => (
                    <span className="block max-w-[180px] truncate" title={m.name ?? ''}>
                      {m.name || '—'}
                    </span>
                  ),
                },
                {
                  key: 'fields',
                  header: t('lists.col.fields'),
                  cell: (m) => {
                    const text = Object.entries(m.fields)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join(' · ');
                    return (
                      <span className="block max-w-[320px] truncate text-text-muted" title={text}>
                        {text || '—'}
                      </span>
                    );
                  },
                },
                { key: 'added', header: t('lists.col.added'), width: '130px', cell: (m) => <span className="text-text-muted">{dateOnly(m.addedAt, lang)}</span> },
              ]}
            />
            {members.moreError ? <ErrorState inline title={t('common.loadFailed')} error={members.moreError} onRetry={members.loadMore} /> : null}
            {members.hasMore ? (
              <div>
                <Button size="sm" onClick={members.loadMore} loading={members.loadingMore}>
                  {t('lists.detail.loadMore')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>

      {list ? (
        <>
          <ImportDialog open={importing} target={{ kind: 'list', list, onChanged: changed }} onClose={() => setImporting(false)} />
          <ListNameDialog
            open={renaming}
            list={list}
            onClose={() => setRenaming(false)}
            onSaved={(next) => {
              lists.set((all) => all?.map((l) => (l.id === next.id ? next : l)));
              toast({ message: t('lists.renamed'), tone: 'success' });
            }}
          />
          <ConfirmDialog
            open={deleting}
            onClose={() => setDeleting(false)}
            title={t('lists.deleteTitle', { name: list.name })}
            description={t('lists.deleteFact', { n: count(list.memberCount, lang) })}
            confirmLabel={t('lists.delete')}
            onConfirm={async () => {
              await api.deleteList(list.id);
              toast({ message: t('lists.deleted'), tone: 'success' });
              navigate(paths.lists());
            }}
          />
          <ConfirmDialog
            open={removing}
            onClose={() => setRemoving(false)}
            title={t('lists.removeTitle', { n: count(selected.size, lang) })}
            description={t('lists.removeFact')}
            confirmLabel={t('lists.removeSubmit')}
            onConfirm={async () => {
              const emails = [...selected];
              let next: ListSummary | null = null;
              try {
                for (let i = 0; i < emails.length; i += UPSERT_MAX) next = await api.removeMembers(list.id, emails.slice(i, i + UPSERT_MAX));
              } catch (e) {
                // Part of a large selection may be gone already: show the list as it is now (removing again is harmless).
                if (next) refreshed(next);
                throw e;
              }
              toast({ message: t('lists.removed', { n: count(emails.length, lang) }), tone: 'success' });
              if (next) changed(next);
            }}
          />
        </>
      ) : null}
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">{children}</div>;
}
