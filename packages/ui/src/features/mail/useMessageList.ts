import { useEffect, useRef } from 'react';
import type { ListMessagesQuery, MailboxSummary, MessagePage } from '@email-blast/api';
import { api } from '../../lib/api';
import { useQuery, type Query } from '../../lib/query';

/** Page 1 of a plain folder view is reloaded this often (new mail; a WebSocket push comes later). */
export const LIST_POLL_MS = 30_000;

/**
 * Page 1 of the message list (`null` query: no list).
 *
 * - A plain folder, or a sidebar scope (domain, address: indexed, a few rows read), is polled every 30 s.
 * - A search or filter (`searching`) is not polled: its conditions read past the index and can scan the whole folder
 *   each time. It reloads when the person asks (new conditions, retry, 'Index now', empty trash) and when the
 *   mailbox summary (the sidebar's conditional poll) shows a different total for this folder: mail came in, moved or
 *   went away. Unread counts alone do not reload it, so the message being read stays in an 'unread' list.
 * - Such a background reload asks the Worker to skip its count of unparsed mail (`countUnparsed: false`, a COUNT over
 *   the scope) and keeps the count shown; the person's own reloads count again.
 */
export function useMessageList(query: ListMessagesQuery | null, searching: boolean, mailbox: MailboxSummary | undefined): Query<MessagePage> {
  const key = JSON.stringify(query);
  /** The next load is a background reload. */
  const quiet = useRef(false);
  /** The last count the Worker gave, for the query it counted. */
  const counted = useRef<{ key: string; unparsed: number | undefined } | null>(null);

  const list = useQuery<MessagePage>(
    query
      ? async () => {
          const keep = quiet.current && counted.current?.key === key ? counted.current : null;
          quiet.current = false;
          const page = await api.listMessages(keep ? { ...query, countUnparsed: false } : query);
          if (keep) return { ...page, unparsed: keep.unparsed };
          counted.current = { key, unparsed: page.unparsed };
          return page;
        }
      : null,
    [key],
    { pollMs: searching ? undefined : LIST_POLL_MS },
  );

  const folder = query?.folder ?? (query ? 'inbox' : undefined);
  const total = folder ? mailbox?.folders[folder]?.total : undefined;
  const seen = useRef<{ key: string; total: number } | null>(null);
  const retry = list.retry;
  useEffect(() => {
    const prev = seen.current;
    if (total === undefined) return;
    seen.current = { key, total };
    // A new query loads by itself; the first summary only sets the baseline.
    if (!searching || !prev || prev.key !== key || prev.total === total) return;
    quiet.current = true;
    retry();
  }, [key, total, searching, retry]);

  return list;
}
