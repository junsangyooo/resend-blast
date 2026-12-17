import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { Trash2 } from 'lucide-react';
import type { MessageSummary } from '@email-blast/api';
import { Button, ConfirmDialog, useToast } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { isMailFolder, paths } from '../../lib/routes';
import { MessageList } from './MessageList';
import { Reader, ReaderEmpty } from './Reader';
import { useMailbox, useMailMeta } from './mailbox';
import { backfillPreviews } from './backfill';
import { useAiAccess } from './ai';
import { DraftsView } from './Drafts';
import { SaveFilterDialog } from './search';
import { filterSearch, hasSearch, isFiltered, isMultiDomain, listFolder, listQuery, openSavedFilter, readFilters, readSearch, savedQuery, sharedLocalParts, type SearchFilters } from './filters';
import { joinPages, slidOff } from './pages';
import { useMessageList } from './useMessageList';

const SEARCH_DEBOUNCE_MS = 250;
/** Unparsed messages one 'Index now' parses (newest first). */
const PARSE_BATCH = 50;

interface More {
  items: MessageSummary[];
  /** null = not loaded yet (use the first page's cursor); '' = no more pages. */
  cursor: string | null;
  loading: boolean;
  error: unknown;
}
const NO_MORE: More = { items: [], cursor: null, loading: false, error: null };

/**
 * `/mail/:folder/:messageId?`. The URL holds the scope (`?domain=&address=|others=1`, kept across folders)
 * and the search (`q`, `from`, `since`, `until`, `label`, chips), so a saved filter is just a link.
 */
export function MailPage() {
  const { t } = useT();
  const toast = useToast();
  const { folder: folderParam, messageId } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const mailbox = useMailbox();
  const { settings } = useMailMeta();
  const folder = isMailFolder(folderParam) ? folderParam : null;
  const ai = useAiAccess(Boolean(messageId) && folder !== 'drafts');
  const filters = useMemo(() => readFilters(params), [params]);
  const searchFilters = useMemo(() => readSearch(params), [params]);
  const search = filterSearch(filters, searchFilters);
  const [text, setText] = useState(searchFilters.q);
  const [saving, setSaving] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [more, setMore] = useState<More>(NO_MORE);

  const setSearch = useCallback(
    (s: SearchFilters) => setParams(new URLSearchParams(filterSearch(filters, s)), { replace: true }),
    [filters, setParams],
  );

  // The search box writes `q` into the URL after a pause; a URL change (saved filter, clear) refills the box.
  // A chip or panel change during the pause restarts it with the new conditions, so the write never undoes them.
  useEffect(() => {
    if (text.trim() === searchFilters.q) return;
    const h = setTimeout(() => setSearch({ ...searchFilters, q: text.trim() }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(h);
  }, [text, searchFilters, setSearch]);
  useEffect(() => {
    setText((cur) => (cur.trim() === searchFilters.q ? cur : searchFilters.q));
  }, [searchFilters.q]);

  const workerFolder = folder ? listFolder(folder) : null;
  const query = useMemo(() => (workerFolder ? listQuery(workerFolder, filters, searchFilters) : null), [workerFolder, filters, searchFilters]);
  const key = JSON.stringify(query);
  // New mail: page 1 of a plain folder is polled, also while "more" pages are shown; a search reloads when the
  // sidebar's summary says mail came in or moved (useMessageList).
  const list = useMessageList(query, hasSearch(searchFilters), mailbox.data);
  useEffect(() => setMore(NO_MORE), [key]);

  // A poll that brings new mail pushes the oldest rows of page 1 down: they join the rows loaded through "more"
  // (when there are any; otherwise "more" loads them). `update` keeps this copy in step with local changes.
  const shownFirst = useRef<MessageSummary[] | undefined>(undefined);
  useEffect(() => {
    const page = list.data;
    const prev = shownFirst.current;
    shownFirst.current = page?.items;
    if (!page || !prev) return;
    if (page.nextCursor === null) {
      setMore((m) => (m.items.length || m.cursor !== null ? NO_MORE : m));
      return;
    }
    const slid = slidOff(prev, page.items);
    if (slid.length) setMore((m) => (m.items.length ? { ...m, items: joinPages(slid, m.items) } : m));
  }, [list.data]);

  const items = useMemo(() => (list.data ? joinPages(list.data.items, more.items) : undefined), [list.data, more.items]);
  const nextCursor = more.cursor ?? list.data?.nextCursor ?? null;

  const loadMore = useCallback(async () => {
    if (!query || !nextCursor) return;
    setMore((m) => ({ ...m, loading: true, error: null }));
    try {
      const page = await api.listMessages({ ...query, cursor: nextCursor });
      setMore((m) => ({ items: [...m.items, ...page.items], cursor: page.nextCursor ?? '', loading: false, error: null }));
    } catch (error) {
      setMore((m) => ({ ...m, loading: false, error }));
    }
  }, [query, nextCursor]);

  const setList = list.set;
  const update = useCallback(
    (fn: (list: MessageSummary[]) => MessageSummary[]) => {
      if (shownFirst.current) shownFirst.current = fn(shownFirst.current);
      setList((p) => (p ? { ...p, items: fn(p.items) } : p));
      setMore((m) => ({ ...m, items: fn(m.items) }));
    },
    [setList],
  );

  const replaceItem = useCallback(
    (m: MessageSummary) => {
      update((xs) => xs.map((x) => (x.id === m.id ? m : x)));
      mailbox.retry();
    },
    [update, mailbox],
  );

  const setLabels = useCallback(
    async (m: MessageSummary, labelIds: string[]) => {
      try {
        replaceItem(await api.patchMessage(m.id, { labelIds }));
      } catch (e) {
        toast({ tone: 'error', message: `${t('mail.label.applyFailed')} · ${t(errorKey(e))}` });
      }
    },
    [replaceItem, toast, t],
  );

  const removeItem = useCallback(
    (id: string) => {
      update((xs) => xs.filter((x) => x.id !== id));
      if (folder) navigate(paths.mail(folder, undefined, search));
      mailbox.retry();
    },
    [update, mailbox, navigate, folder, search],
  );

  // Fill missing previews for what is on screen (one parse per message, ever).
  useEffect(() => {
    if (items?.length) void backfillPreviews(items, (m) => update((xs) => xs.map((x) => (x.id === m.id ? { ...m, read: x.read } : x))));
  }, [items, update]);

  // A body search or the attachments chip cannot see mail no client has parsed: parse the newest of them, then search again.
  const unparsed = list.data?.unparsed ?? 0;
  const parseUnseen = useCallback(async () => {
    if (!query) return;
    setParsing(true);
    try {
      const page = await api.listMessages({ ...query, q: undefined, attachments: undefined, unparsed: true, limit: PARSE_BATCH });
      await backfillPreviews(page.items, () => undefined);
      list.retry();
    } catch (e) {
      toast({ tone: 'error', message: `${t('mail.list.loadError')} · ${t(errorKey(e))}` });
    } finally {
      setParsing(false);
    }
  }, [query, list, toast, t]);

  const emptyTrash = async () => {
    const { deleted } = await api.emptyTrash();
    setMore(NO_MORE);
    list.retry();
    mailbox.retry();
    if (messageId && folder) navigate(paths.mail(folder, undefined, search));
    toast({ tone: 'success', message: t('mail.trash.emptied', { n: deleted }) });
  };

  if (!folder) return <Navigate to={paths.mail('inbox', undefined, search)} replace />;
  if (!workerFolder) return <DraftsView draftId={messageId ?? null} search={filterSearch(filters)} />;

  const multi = isMultiDomain(mailbox.data);
  // `hello@` of two domains (one since removed) read the same: those rows show the full address.
  const shared = sharedLocalParts((mailbox.data?.addresses ?? []).filter((a) => !filters.domain || a.domain === filters.domain));
  const trashCount = mailbox.data?.folders.trash.total ?? items?.length ?? 0;
  const subtitle =
    filters.address.kind === 'address'
      ? filters.address.address
      : filters.address.kind === 'other'
        ? t('mail.nav.otherAddresses')
        : (filters.domain ?? t('mail.list.allAddresses'));
  const hint = items?.find((x) => x.id === messageId) ?? null;
  const openFilter = openSavedFilter(settings.data?.mail.savedFilters ?? [], workerFolder, filters, searchFilters);

  return (
    <div className="flex h-full min-h-0">
      <MessageList
        title={t(`mail.folder.${folder}`)}
        subtitle={subtitle}
        savedName={openFilter?.name ?? null}
        items={items}
        error={list.error}
        onRetry={list.retry}
        hasMore={Boolean(nextCursor)}
        loadingMore={more.loading}
        moreError={more.error}
        onMore={loadMore}
        filtered={isFiltered(filters, searchFilters)}
        fullAddress={(m) => (multi && !filters.domain) || shared.has(m.ourLocalPart)}
        unparsed={unparsed > 0 ? { n: unparsed, parsing, onParse: () => void parseUnseen() } : null}
        actions={
          folder === 'trash' && items?.length ? (
            <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setEmptying(true)}>
              {t('mail.trash.empty')}
            </Button>
          ) : null
        }
        selectedId={messageId ?? null}
        text={text}
        onText={setText}
        search={searchFilters}
        onSearch={setSearch}
        onSaveFilter={() => setSaving(true)}
        onSelect={(m) => navigate(paths.mail(folder, m.id, search))}
        onLabels={setLabels}
      />
      {messageId ? (
        <Reader key={messageId} id={messageId} hint={hint} onChanged={replaceItem} onRemoved={removeItem} onLabels={setLabels} ai={ai} />
      ) : (
        <ReaderEmpty />
      )}
      <ConfirmDialog
        open={emptying}
        title={t('mail.trash.emptyTitle')}
        description={t('mail.trash.emptyText', { n: trashCount })}
        confirmLabel={t('mail.trash.empty')}
        onConfirm={emptyTrash}
        onClose={() => setEmptying(false)}
      />
      <SaveFilterDialog
        open={saving}
        onClose={() => setSaving(false)}
        query={savedQuery(workerFolder, filters, searchFilters)}
        onSaved={(f) => toast({ tone: 'success', message: t('mail.saved.saved', { name: f.name }) })}
      />
    </div>
  );
}
