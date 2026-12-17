import type { MessageSummary } from '@email-blast/api';

/** `a` comes after `b` in the Worker's list order (newest first, then id: queries.ts ORDER BY date DESC, id DESC). */
const sortsAfter = (a: MessageSummary, b: MessageSummary) => a.date < b.date || (a.date === b.date && a.id < b.id);

/**
 * Rows of the previous first page that a fresh poll of page 1 pushed down (newer mail came in): older than the new
 * page's last row, so they now belong with the rows loaded through "more". A row missing from inside the new page's
 * range was moved away (another window, an agent) and is not kept.
 */
export function slidOff(prev: readonly MessageSummary[], next: readonly MessageSummary[]): MessageSummary[] {
  const last = next[next.length - 1];
  if (!last) return [];
  const ids = new Set(next.map((m) => m.id));
  return prev.filter((m) => !ids.has(m.id) && sortsAfter(m, last));
}

/** Page 1 followed by the rows loaded through "more" that page 1 does not hold (a row can move up into it). */
export function joinPages(first: readonly MessageSummary[], rest: readonly MessageSummary[]): MessageSummary[] {
  const ids = new Set(first.map((m) => m.id));
  return [...first, ...rest.filter((m) => !ids.has(m.id))];
}
