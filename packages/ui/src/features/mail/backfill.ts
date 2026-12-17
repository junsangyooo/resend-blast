import type { MessageSummary } from '@email-blast/api';
import { api } from '../../lib/api';
import { parseRaw, toParsedUpdate } from './parse';
import { needsHeaderFix } from './headers';

const inFlight = new Set<string>();
const failed = new Set<string>();
/**
 * Messages this window already parsed and wrote back. Not parsed again this session, even when a header still
 * reads undecoded afterwards (a subject neither side can decode stays that way; a re-parse every poll would
 * download the raw source again and again for nothing).
 */
const done = new Set<string>();

export const markParsed = (id: string) => void done.add(id);

/** Rows still waiting for their first parse in this window: no preview yet, or a header the Worker could not decode. */
export function needsParse(m: MessageSummary): boolean {
  return !done.has(m.id) && (m.preview === null || needsHeaderFix(m));
}

/**
 * The Worker stores headers only. The first client that lists a message parses its raw source once
 * and writes the preview and attachment list back (two at a time, newest first).
 */
export async function backfillPreviews(items: readonly MessageSummary[], onUpdated: (m: MessageSummary) => void, concurrency = 2) {
  const todo = items.filter((m) => needsParse(m) && !inFlight.has(m.id) && !failed.has(m.id));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const m = todo[next++];
      inFlight.add(m.id);
      try {
        const parsed = await parseRaw(await api.getRaw(m.id));
        const saved = await api.saveParsed(m.id, toParsedUpdate(parsed, needsHeaderFix(m)));
        markParsed(m.id);
        onUpdated(saved);
      } catch {
        // Not shown as an error: the row keeps its subject and sender and simply lacks a preview.
        // Retried on the next app start.
        failed.add(m.id);
      } finally {
        inFlight.delete(m.id);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
}
