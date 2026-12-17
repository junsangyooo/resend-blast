import { useState } from 'react';
import { Link, useMatch, useSearchParams } from 'react-router';
import { Archive, AtSign, Bookmark, FilePenLine, Globe, Inbox, Send, Settings2, Tag, Trash2, X, type LucideIcon } from 'lucide-react';
import type { SavedFilter } from '@email-blast/api';
import { NavItem, NavSection } from '../../components/NavItem';
import { ConfirmDialog, ErrorState, IconButton } from '../../components/ui';
import { useT, type Key } from '../../lib/i18n';
import { isMailFolder, paths, type MailFolder } from '../../lib/routes';
import { useMailbox, useMailMeta } from './mailbox';
import { NO_SEARCH, addressLabel, byDomain, filterSearch, groupAddresses, isMultiDomain, openSaved, readFilters, readSearch, sharedLocalParts, type AddressFilter, type MailFilters } from './filters';

const FOLDER_NAV: { folder: MailFolder; icon: LucideIcon; label: Key }[] = [
  { folder: 'inbox', icon: Inbox, label: 'mail.folder.inbox' },
  { folder: 'sent', icon: Send, label: 'mail.folder.sent' },
  { folder: 'drafts', icon: FilePenLine, label: 'mail.folder.drafts' },
  { folder: 'archive', icon: Archive, label: 'mail.folder.archive' },
  { folder: 'trash', icon: Trash2, label: 'mail.folder.trash' },
];

const sameAddress = (a: AddressFilter, b: AddressFilter) =>
  a.kind === b.kind && (a.kind !== 'address' || (b.kind === 'address' && a.address === b.address));

/**
 * Sidebar part of the mail feature: folders with unread counts, domains (2+ only), received-at addresses,
 * labels (once any exist) and saved filters.
 */
export function MailNav() {
  const { t } = useT();
  const mailbox = useMailbox();
  const { labels, settings } = useMailMeta();
  const [removing, setRemoving] = useState<SavedFilter | null>(null);
  const match = useMatch('/mail/:folder/*');
  const [params] = useSearchParams();
  const inMail = match !== null && isMailFolder(match.params.folder);
  const folder: MailFolder = inMail && isMailFolder(match.params.folder) ? match.params.folder : 'inbox';
  const current: MailFilters = inMail ? readFilters(params) : { domain: null, address: { kind: 'all' } };
  const search = filterSearch(current);
  const data = mailbox.data;
  const multi = isMultiDomain(data);
  const groups = groupAddresses(data, current.domain);
  const fullAddress = multi && !current.domain;
  // Under one heading, `hello@` of two domains (one since removed) would read the same: those show in full.
  const shared = sharedLocalParts(groups.shown);
  const to = (f: MailFilters) => paths.mail(folder, undefined, filterSearch(f));
  const isAddress = (a: AddressFilter) => inMail && sameAddress(current.address, a);
  const currentSearch = inMail ? readSearch(params) : null;
  const fullSearch = currentSearch ? filterSearch(current, currentSearch) : null;
  const saved = settings.data?.mail.savedFilters ?? [];

  return (
    <>
      <NavSection>
        {FOLDER_NAV.map((f) => (
          <NavItem
            key={f.folder}
            to={paths.mail(f.folder, undefined, search)}
            icon={f.icon}
            label={t(f.label)}
            count={f.folder === 'inbox' ? data?.folders.inbox.unread : undefined}
            countStrong
            selected={inMail && folder === f.folder}
          />
        ))}
      </NavSection>

      {mailbox.error && !data ? <ErrorState inline title={t('common.loadFailed')} error={mailbox.error} onRetry={mailbox.retry} className="px-inline" /> : null}

      {multi && data ? (
        <NavSection label={t('mail.nav.domains')}>
          <NavItem to={to({ domain: null, address: { kind: 'all' } })} icon={Globe} label={t('mail.nav.all')} selected={inMail && !current.domain} />
          {data.domains.map((d) => (
            <NavItem
              key={d.domain}
              to={to({ domain: d.domain, address: { kind: 'all' } })}
              icon={Globe}
              label={d.domain}
              count={d.unread}
              selected={inMail && current.domain === d.domain}
            />
          ))}
        </NavSection>
      ) : null}

      {groups.shown.length > 0 ? (
        <NavSection label={t('mail.nav.addresses')}>
          <NavItem to={to({ ...current, address: { kind: 'all' } })} icon={AtSign} label={t('mail.nav.all')} selected={isAddress({ kind: 'all' })} />
          {/* Several domains together: `help@` under its domain, so the domain is never cut off. */}
          {(fullAddress ? byDomain(groups.shown) : [{ domain: null, addresses: groups.shown }]).map((g) => (
            <div key={g.domain ?? '-'} className="flex flex-col gap-hair">
              {g.domain ? (
                <div className="truncate pt-tight pl-inline text-caption text-text-muted" title={g.domain}>
                  {g.domain}
                </div>
              ) : null}
              {g.addresses.map((a) => (
                <NavItem
                  key={a.address}
                  to={to({ ...current, address: { kind: 'address', address: a.address } })}
                  icon={AtSign}
                  label={addressLabel(a, !fullAddress && shared.has(a.localPart))}
                  count={a.unread}
                  selected={isAddress({ kind: 'address', address: a.address })}
                />
              ))}
            </div>
          ))}
          {groups.others.length > 0 ? (
            <NavItem
              to={to({ ...current, address: { kind: 'other' } })}
              icon={AtSign}
              label={t('mail.nav.otherAddresses')}
              count={groups.otherUnread}
              selected={isAddress({ kind: 'other' })}
            />
          ) : null}
        </NavSection>
      ) : null}

      {labels.data?.length ? (
        <NavSection>
          <div className="flex items-center justify-between pr-hair pl-inline">
            <span className="text-caption text-text-muted">{t('mail.nav.labels')}</span>
            {/* One label manager: Settings › Labels. */}
            <Link
              to={paths.settings('labels')}
              aria-label={t('mail.label.manage')}
              title={t('mail.label.manage')}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-icon-default hover:bg-bg-subtle"
            >
              <Settings2 size={18} strokeWidth={1.5} aria-hidden />
            </Link>
          </div>
          {labels.data.map((l) => (
            <NavItem
              key={l.id}
              to={paths.mail(folder === 'drafts' ? 'inbox' : folder, undefined, filterSearch(current, { ...NO_SEARCH, labelId: l.id }))}
              icon={Tag}
              label={l.name}
              selected={inMail && currentSearch?.labelId === l.id}
            />
          ))}
        </NavSection>
      ) : null}

      {saved.length ? (
        <NavSection label={t('mail.nav.saved')}>
          {saved.map((f) => {
            const target = openSaved(f.query);
            const selected = inMail && folder === target.folder && fullSearch === target.search;
            return (
              <div key={f.id} className="group relative">
                <NavItem to={paths.mail(target.folder, undefined, target.search)} icon={Bookmark} label={f.name} selected={selected} />
                <IconButton
                  icon={X}
                  label={t('mail.saved.delete', { name: f.name })}
                  size="sm"
                  onClick={() => setRemoving(f)}
                  className="absolute top-0 right-0 size-7 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                />
              </div>
            );
          })}
        </NavSection>
      ) : null}

      {labels.error && !labels.data ? <ErrorState inline title={t('mail.label.loadFailed')} error={labels.error} onRetry={labels.retry} className="px-inline" /> : null}
      {settings.error && !settings.data ? <ErrorState inline title={t('mail.saved.loadFailed')} error={settings.error} onRetry={settings.retry} className="px-inline" /> : null}

      <DeleteSaved filter={removing} onClose={() => setRemoving(null)} />
    </>
  );
}

function DeleteSaved({ filter, onClose }: { filter: SavedFilter | null; onClose: () => void }) {
  const { t } = useT();
  const { updateSavedFilters } = useMailMeta();
  return (
    <ConfirmDialog
      open={filter !== null}
      title={t('mail.saved.deleteTitle', { name: filter?.name ?? '' })}
      description={t('mail.saved.deleteText')}
      confirmLabel={t('common.delete')}
      onClose={onClose}
      onConfirm={() => {
        const id = filter!.id;
        return updateSavedFilters((list) => list.filter((f) => f.id !== id));
      }}
    />
  );
}
