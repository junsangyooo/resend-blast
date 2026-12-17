import type { ImportColumn, ImportMember } from '@email-blast/core/import-parser';
import { LIST_LIMITS, SUPPRESSION_BATCH_MAX, type MembersUpsert } from '@email-blast/api';

/** Limits the list API enforces (apps/worker routes/bulk.ts). */
export const LIST_MAX_MEMBERS = LIST_LIMITS.members;
export const UPSERT_MAX = LIST_LIMITS.upsert;
export const FIELDS_MAX = LIST_LIMITS.fields;
export const FIELD_KEY_MAX = 64;

/** One column as the import screen shows it: company and title are their own choices ({{company}}, {{title}}). */
export type ColumnRole = 'email' | 'name' | 'company' | 'title' | 'field' | 'skip';
export interface ColumnChoice {
  role: ColumnRole;
  /** Field name for 'field' (defaults to the header text). */
  key: string;
}

export type MappingProblem = 'no_email' | 'many_email' | 'many_name' | 'field_key' | 'field_dup' | 'too_many_fields';

/** Header names of a sign-up source column (lower case, spaces and `_`/`-` removed). */
const SOURCE_HEADERS = new Set(['가입경로', '유입경로', '가입채널', '유입채널', '출처', '유입', '가입출처', 'source', 'signupsource', 'leadsource', 'utmsource', 'channel']);
const sourceHeader = (h: string) => SOURCE_HEADERS.has(h.trim().toLowerCase().replace(/[\s_-]+/g, ''));

/**
 * The core guess (from the header) as screen choices; `field` keys company/title become their own roles. A sign-up
 * source column the core does not know is kept as the field `source` (where an address came from stays with it).
 */
export function choicesFrom(guess: ImportColumn[], header: string[]): ColumnChoice[] {
  let sourceTaken = false;
  return guess.map((g, i) => {
    const key = (header[i] ?? '').trim().slice(0, FIELD_KEY_MAX);
    if (g.role === 'skip' && !sourceTaken && sourceHeader(key)) {
      sourceTaken = true;
      return { role: 'field', key: 'source' };
    }
    if (g.role !== 'field') return { role: g.role, key };
    return g.key === 'company' || g.key === 'title' ? { role: g.key, key: g.key } : { role: 'field', key: g.key };
  });
}

/** Screen choices → the core mapping. */
export function toImportColumns(choices: ColumnChoice[]): ImportColumn[] {
  return choices.map((c): ImportColumn => {
    if (c.role === 'company' || c.role === 'title') return { role: 'field', key: c.role };
    if (c.role === 'field') return { role: 'field', key: c.key.trim() };
    return { role: c.role };
  });
}

/** What keeps the mapping from importing, in the order the screen lists them. */
export function mappingProblems(choices: ColumnChoice[]): MappingProblem[] {
  const out: MappingProblem[] = [];
  const count = (r: ColumnRole) => choices.filter((c) => c.role === r).length;
  if (count('email') === 0) out.push('no_email');
  if (count('email') > 1) out.push('many_email');
  if (count('name') > 1) out.push('many_name');
  const keys = toImportColumns(choices).flatMap((c) => (c.role === 'field' ? [c.key] : []));
  if (keys.some((k) => !k)) out.push('field_key');
  const named = keys.filter(Boolean);
  if (new Set(named).size !== named.length) out.push('field_dup');
  if (keys.length > FIELDS_MAX) out.push('too_many_fields');
  return out;
}

/** Whether the import would pass the list size the Worker allows (it counts current + new for 'add'). */
export function fitsList(current: number, incoming: number, mode: MembersUpsert['mode']): boolean {
  return (mode === 'replace' ? 0 : current) + incoming <= LIST_MAX_MEMBERS;
}

/**
 * Calls of at most 10,000 members. 'replace' empties the list with the first call only; the rest add, so a
 * stop halfway leaves the first part saved and the rest can be retried with 'add'.
 */
export function importCalls(members: ImportMember[], mode: MembersUpsert['mode']): MembersUpsert[] {
  const calls: MembersUpsert[] = [];
  for (let i = 0; i < members.length; i += UPSERT_MAX) {
    calls.push({ members: members.slice(i, i + UPSERT_MAX), mode: i === 0 ? mode : 'add' });
  }
  return calls;
}

/** For an import into suppressions only the address column counts: names and fields are not stored there. */
export function suppressionProblems(choices: ColumnChoice[]): MappingProblem[] {
  return mappingProblems(choices).filter((p) => p === 'no_email' || p === 'many_email');
}

/**
 * Suppression imports in calls of at most SUPPRESSION_BATCH_MAX addresses (one batch request each; only the
 * addresses are sent, the mode is always 'add'). A stop halfway keeps the calls done; the rest can be retried.
 */
export function suppressionCalls(members: ImportMember[]): MembersUpsert[] {
  const calls: MembersUpsert[] = [];
  for (let i = 0; i < members.length; i += SUPPRESSION_BATCH_MAX) calls.push({ members: members.slice(i, i + SUPPRESSION_BATCH_MAX), mode: 'add' });
  return calls;
}
