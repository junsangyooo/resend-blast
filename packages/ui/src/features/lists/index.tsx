import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { MoreHorizontal, Pencil, Plus, Trash2, UsersRound } from 'lucide-react';
import type { ListSummary } from '@email-blast/api';
import { Button, EmptyState, ErrorState, IconButton, Menu, PageHeader, Skeleton, Table, Tabs, useToast } from '../../components/ui';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { api } from '../../lib/api';
import { count, listTime } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { ListDetail } from './ListDetail';
import { ListNameDialog } from './ListNameDialog';
import { Suppressions } from './Suppressions';

type Tab = 'lists' | 'suppressions';

/** `/lists` (lists · suppressions, `?tab=suppressions`) and `/lists/:id`. */
export function ListsPage() {
  const { id } = useParams();
  return id ? <ListDetail key={id} id={id} /> : <ListsOverview />;
}

function ListsOverview() {
  const { t } = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'suppressions' ? 'suppressions' : 'lists';
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader
        title={t('lists.title')}
        actions={
          tab === 'lists' ? (
            <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
              {t('lists.new')}
            </Button>
          ) : null
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-section py-block">
        <Tabs
          label={t('lists.tabs.label')}
          value={tab}
          onChange={(next) => setParams(next === 'lists' ? {} : { tab: next }, { replace: true })}
          items={[
            { id: 'lists', label: t('lists.tab.lists') },
            { id: 'suppressions', label: t('lists.tab.suppressions') },
          ]}
        >
          {tab === 'lists' ? <ListsTable onCreate={() => setCreating(true)} /> : <Suppressions />}
        </Tabs>
      </div>
      <ListNameDialog open={creating} onClose={() => setCreating(false)} onSaved={(l) => {
          toast({ message: t('lists.created'), tone: 'success' });
          navigate(paths.lists(l.id));
        }}
      />
    </div>
  );
}

function ListsTable({ onCreate }: { onCreate: () => void }) {
  const { t, lang } = useT();
  const toast = useToast();
  const lists = useQuery(() => api.lists(), []);
  const [renaming, setRenaming] = useState<ListSummary | undefined>();
  const [deleting, setDeleting] = useState<ListSummary | null>(null);

  if (lists.error) return <ErrorState title={t('lists.loadError')} error={lists.error} onRetry={lists.retry} />;
  if (lists.data === undefined) {
    return (
      <div aria-busy className="flex flex-col gap-inline">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-11 w-full" />
        ))}
      </div>
    );
  }
  if (lists.data.length === 0) {
    return (
      <EmptyState
        icon={UsersRound}
        title={t('lists.empty')}
        description={t('lists.emptyHint')}
        action={
          <Button variant="primary" icon={Plus} onClick={onCreate}>
            {t('lists.new')}
          </Button>
        }
      />
    );
  }

  return (
    <>
      <Table
        label={t('lists.title')}
        rows={lists.data}
        rowKey={(l) => l.id}
        columns={[
          {
            key: 'name',
            header: t('lists.col.name'),
            cell: (l) => (
              <Link to={paths.lists(l.id)} title={l.name} className="block max-w-[520px] truncate font-medium hover:underline">
                {l.name}
              </Link>
            ),
          },
          { key: 'members', header: t('lists.col.members'), align: 'end', width: '140px', cell: (l) => count(l.memberCount, lang) },
          { key: 'updated', header: t('lists.col.updated'), align: 'end', width: '140px', cell: (l) => <span className="text-text-muted">{listTime(l.updatedAt, lang, t('mail.time.yesterday'))}</span> },
          {
            key: 'menu',
            header: <span className="sr-only">{t('lists.col.actions')}</span>,
            align: 'end',
            width: '56px',
            cell: (l) => (
              <Menu
                align="end"
                trigger={(p) => <IconButton {...p} size="sm" icon={MoreHorizontal} label={`${t('lists.menu')} · ${l.name}`} />}
                items={[
                  { id: 'rename', label: t('lists.rename'), icon: Pencil, onSelect: () => setRenaming(l) },
                  { id: 'delete', label: t('lists.delete'), icon: Trash2, danger: true, onSelect: () => setDeleting(l) },
                ]}
              />
            ),
          },
        ]}
      />
      <ListNameDialog
        open={renaming !== undefined}
        list={renaming}
        onClose={() => setRenaming(undefined)}
        onSaved={(next) => {
          lists.set((all) => all?.map((l) => (l.id === next.id ? next : l)));
          toast({ message: t('lists.renamed'), tone: 'success' });
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={deleting ? t('lists.deleteTitle', { name: deleting.name }) : ''}
        description={deleting ? t('lists.deleteFact', { n: count(deleting.memberCount, lang) }) : undefined}
        confirmLabel={t('lists.delete')}
        onConfirm={async () => {
          if (!deleting) return;
          await api.deleteList(deleting.id);
          lists.set((all) => all?.filter((l) => l.id !== deleting.id));
          toast({ message: t('lists.deleted'), tone: 'success' });
        }}
      />
    </>
  );
}
