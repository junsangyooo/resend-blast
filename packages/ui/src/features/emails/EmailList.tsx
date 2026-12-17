import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Copy, FileCode2, FileText, Mail, MoreHorizontal, Plus, Send, Sparkles, Trash2, type LucideIcon } from 'lucide-react';
import type { TemplateKind, TemplateSummary } from '@email-blast/api';
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, IconButton, Menu, PageHeader, Skeleton, Table, useToast, type Column, type Tone } from '../../components/ui';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { listTime } from '../../lib/format';
import { useT, type Key } from '../../lib/i18n';
import { useQuery } from '../../lib/query';
import { paths } from '../../lib/routes';
import { TestSendDialog } from './TestSendDialog';

export const KIND_META: Record<TemplateKind, { icon: LucideIcon; label: Key; tone: Tone }> = {
  html: { icon: FileCode2, label: 'emails.kind.html', tone: 'neutral' },
  text: { icon: FileText, label: 'emails.kind.text', tone: 'neutral' },
  studio: { icon: Sparkles, label: 'emails.kind.studio', tone: 'accent' },
};

const NEW_ITEMS: { kind: TemplateKind; label: Key }[] = [
  { kind: 'html', label: 'emails.new.html' },
  { kind: 'text', label: 'emails.new.text' },
  { kind: 'studio', label: 'emails.new.studio' },
];

export const newEmailPath = (kind: TemplateKind) => `${paths.emails('new')}?kind=${kind}`;

/** /emails: every email, newest change first. */
export function EmailList() {
  const { t, lang } = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const list = useQuery(() => api.templates(), []);
  const [testing, setTesting] = useState<TemplateSummary | null>(null);
  // The test dialog shows the subject as sent and the line a send adds, from the saved template.
  const testTemplate = useQuery(testing ? () => api.getTemplate(testing.id) : null, [testing?.id]);
  const [removing, setRemoving] = useState<TemplateSummary | null>(null);

  const duplicate = async (row: TemplateSummary) => {
    try {
      const copy = await api.duplicateTemplate(row.id);
      list.set((xs) => (xs ? [{ ...copy }, ...xs] : xs));
      toast({ tone: 'success', message: t('emails.duplicated', { name: copy.name }), action: { label: t('emails.open'), onClick: () => navigate(paths.emails(copy.id)) } });
    } catch (e) {
      toast({ tone: 'error', message: `${t('emails.duplicateFailed')} · ${t(errorKey(e))}` });
    }
  };

  const columns: Column<TemplateSummary>[] = [
    {
      key: 'name',
      header: t('emails.col.name'),
      cell: (r) => (
        <span className="flex min-w-0 flex-col py-tight">
          <span className="truncate font-medium">{r.name}</span>
          <span className="truncate text-caption text-text-muted">{r.subject || t('compose.noSubject')}</span>
        </span>
      ),
    },
    {
      key: 'kind',
      header: t('emails.col.kind'),
      width: '140px',
      cell: (r) => {
        const k = KIND_META[r.kind];
        return (
          <Badge tone={k.tone} className="gap-tight">
            <k.icon size={12} strokeWidth={1.75} aria-hidden />
            {t(k.label)}
          </Badge>
        );
      },
    },
    { key: 'updated', header: t('emails.col.updated'), width: '120px', cell: (r) => <span className="text-text-muted">{listTime(r.updatedAt, lang, t('mail.time.yesterday'))}</span> },
    {
      key: 'sends',
      header: t('emails.col.sends'),
      width: '100px',
      align: 'end',
      cell: (r) => <span className={r.sendCount ? undefined : 'text-text-muted'}>{t('emails.sendCount', { n: r.sendCount })}</span>,
    },
    {
      key: 'actions',
      header: <span className="sr-only">{t('emails.col.actions')}</span>,
      width: '56px',
      align: 'end',
      cell: (r) => (
        // The row opens the email; the menu must not.
        <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="flex justify-end">
          <Menu
            align="end"
            trigger={(p) => <IconButton {...p} icon={MoreHorizontal} label={t('emails.actions', { name: r.name })} size="sm" />}
            items={[
              { id: 'test', label: t('emails.test.title'), icon: Send, onSelect: () => setTesting(r) },
              { id: 'copy', label: t('emails.duplicate'), icon: Copy, onSelect: () => void duplicate(r) },
              { id: 'delete', label: t('common.delete'), icon: Trash2, danger: true, onSelect: () => setRemoving(r) },
            ]}
          />
        </div>
      ),
    },
  ];

  const newMenu = (
    <Menu
      align="end"
      trigger={(p) => (
        <Button {...p} variant="primary" icon={Plus}>
          {t('emails.new')}
        </Button>
      )}
      items={NEW_ITEMS.map((n) => ({ id: n.kind, label: t(n.label), icon: KIND_META[n.kind].icon, onSelect: () => navigate(newEmailPath(n.kind)) }))}
    />
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader title={t('emails.title')} subtitle={list.data?.length ? t('emails.count', { n: list.data.length }) : undefined} actions={newMenu} />
      <div className="min-h-0 flex-1 overflow-y-auto px-section py-block">
        {list.data === undefined ? (
          list.error ? (
            <ErrorState title={t('emails.loadFailed')} error={list.error} onRetry={list.retry} />
          ) : (
            <div aria-busy="true" aria-label={t('common.loading')} className="flex flex-col gap-control">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-11 w-full" />
              ))}
            </div>
          )
        ) : list.data.length === 0 ? (
          <EmptyState
            icon={Mail}
            title={t('emails.empty')}
            description={t('emails.emptyHint')}
            className="py-[64px]"
            action={
              <div className="flex flex-wrap justify-center gap-inline">
                {NEW_ITEMS.map((n) => (
                  <Button key={n.kind} icon={KIND_META[n.kind].icon} onClick={() => navigate(newEmailPath(n.kind))}>
                    {t(n.label)}
                  </Button>
                ))}
              </div>
            }
          />
        ) : (
          <>
            {list.error ? <ErrorState inline title={t('emails.loadFailed')} error={list.error} onRetry={list.retry} className="mb-block" /> : null}
            <Table label={t('emails.title')} columns={columns} rows={list.data} rowKey={(r) => r.id} onRowClick={(r) => navigate(paths.emails(r.id))} className="table-fixed" />
          </>
        )}
      </div>
      <TestSendDialog
        open={testing !== null}
        onClose={() => setTesting(null)}
        name={testing?.name ?? ''}
        subject={testTemplate.data?.subject}
        content={testTemplate.data}
        prepare={async () => testing!.id}
      />
      <ConfirmDialog
        open={removing !== null}
        title={t('emails.deleteTitle', { name: removing?.name ?? '' })}
        description={t('emails.deleteText')}
        confirmLabel={t('common.delete')}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const id = removing!.id;
          await api.deleteTemplate(id);
          list.set((xs) => xs?.filter((x) => x.id !== id));
        }}
      />
    </div>
  );
}
