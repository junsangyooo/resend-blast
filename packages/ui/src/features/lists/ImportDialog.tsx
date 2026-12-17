import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import type { ListSummary, MembersUpsert } from '@email-blast/api';
import type { MappedImport } from '@email-blast/core/import-parser';
import { parseRecipientGrid } from '@email-blast/core/recipients';
import { Badge, Button, Dialog, Select, Input, Tabs, Textarea, cx, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { errorKey } from '../../lib/errors';
import { useT, type Key } from '../../lib/i18n';
import { count } from '../../lib/format';
import {
  choicesFrom, fitsList, importCalls, mappingProblems, suppressionCalls, suppressionProblems, toImportColumns, type ColumnChoice, type ColumnRole, type MappingProblem,
} from './importMap';

type Parser = typeof import('@email-blast/core/import-parser');
type Source = 'file' | 'paste';
type Problem = MappingProblem | 'nothing' | 'too_many';

type FileState =
  | { status: 'idle' }
  | { status: 'reading' }
  | { status: 'failed'; reason: 'read' | 'empty' }
  | { status: 'ready'; name: string; header: string[]; rows: string[][]; otherSheets: number; parser: Parser };

type RunState = { status: 'idle' } | { status: 'saving'; done: number; total: number } | { status: 'failed'; error: unknown; done: number; rest: MembersUpsert[] };

const ROLES: ColumnRole[] = ['email', 'name', 'company', 'title', 'field', 'skip'];
/** Suppressions keep only the address. */
const SUPPRESSION_ROLES: ColumnRole[] = ['email', 'skip'];
const PREVIEW_ROWS = 5;

/** Where the addresses go: a list (its members change), or suppressions as 'unsubscribe' (left out of every send). */
export type ImportTarget =
  | { kind: 'list'; list: ListSummary; /** The list changed (also after a partial import). */ onChanged: (list: ListSummary) => void }
  | { kind: 'suppressions'; /** Some addresses were added (also after a partial import). */ onChanged: () => void };

interface Props {
  open: boolean;
  target: ImportTarget;
  onClose: () => void;
}

/** One batch request: the call's addresses as 'unsubscribe' (an address already suppressed keeps its record). */
async function addSuppressions(call: MembersUpsert): Promise<void> {
  await api.addSuppressions(call.members.map((m) => m.email), 'unsubscribe');
}

/**
 * Import addresses from CSV/XLSX (columns checked and changed) or pasted text: into a list, or straight into
 * suppressions (only the address column counts there; no add/replace choice).
 */
export function ImportDialog({ open, target, onClose }: Props) {
  const list = target.kind === 'list' ? target.list : null;
  const { t, lang } = useT();
  const toast = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const pasteId = useId();
  const [source, setSource] = useState<Source>('file');
  const [file, setFile] = useState<FileState>({ status: 'idle' });
  const [choices, setChoices] = useState<ColumnChoice[]>([]);
  const [paste, setPaste] = useState('');
  const [mode, setMode] = useState<MembersUpsert['mode']>('add');
  const [run, setRun] = useState<RunState>({ status: 'idle' });

  useEffect(() => {
    if (!open) return;
    setSource('file');
    setFile({ status: 'idle' });
    setChoices([]);
    setPaste('');
    setMode('add');
    setRun({ status: 'idle' });
  }, [open]);

  const pick = async (f: File) => {
    setFile({ status: 'reading' });
    try {
      const parser = await import('@email-blast/core/import-parser');
      const sheet = await parser.readImportGrid(f);
      const [header, ...rows] = sheet?.grid ?? [];
      if (!sheet || !header || rows.length === 0) return setFile({ status: 'failed', reason: 'empty' });
      const guessed = choicesFrom(parser.guessImportColumns(header), header);
      // Suppressions store the address only: every other column starts (and stays) unused.
      setChoices(list ? guessed : guessed.map((c) => (c.role === 'email' ? c : { ...c, role: 'skip' as const })));
      setFile({ status: 'ready', name: f.name, header, rows, otherSheets: sheet.otherSheetNames.length, parser });
    } catch {
      setFile({ status: 'failed', reason: 'read' });
    }
  };

  const mapped: MappedImport | null = useMemo(() => {
    if (source === 'paste') {
      if (!paste.trim()) return null;
      const r = parseRecipientGrid(paste);
      return { members: r.rows.map((m) => ({ email: m.email, name: m.name ?? null, fields: {} })), invalid: r.ignored.length, duplicate: r.duplicates.length };
    }
    return file.status === 'ready' ? file.parser.applyImportColumns(file.rows, toImportColumns(choices)) : null;
  }, [source, paste, file, choices]);

  const problems: Problem[] = useMemo(() => {
    if (!mapped) return [];
    const out: Problem[] = source !== 'file' ? [] : list ? mappingProblems(choices) : suppressionProblems(choices);
    if (out.length) return out;
    if (mapped.members.length === 0) return ['nothing'];
    if (list && !fitsList(list.memberCount, mapped.members.length, mode)) return ['too_many'];
    return [];
  }, [mapped, source, choices, list, mode]);

  const saving = run.status === 'saving';
  const save = async (calls: MembersUpsert[], doneBefore: number) => {
    const total = doneBefore + calls.reduce((n, c) => n + c.members.length, 0);
    let done = doneBefore;
    setRun({ status: 'saving', done, total });
    for (let i = 0; i < calls.length; i++) {
      try {
        if (target.kind === 'list') target.onChanged(await api.upsertMembers(target.list.id, calls[i]));
        else await addSuppressions(calls[i]);
      } catch (error) {
        if (target.kind === 'suppressions' && done > doneBefore) target.onChanged();
        setRun({ status: 'failed', error, done, rest: calls.slice(i) });
        return;
      }
      done += calls[i].members.length;
      setRun({ status: 'saving', done, total });
    }
    if (target.kind === 'suppressions') target.onChanged();
    toast({ message: t(list ? 'lists.import.done' : 'lists.sup.import.done', { n: count(done, lang) }), tone: 'success' });
    onClose();
  };

  const setChoice = (i: number, next: Partial<ColumnChoice>) => setChoices((cs) => cs.map((c, j) => (j === i ? { ...c, ...next } : c)));
  const n = mapped?.members.length ?? 0;
  const canSave = Boolean(mapped) && problems.length === 0 && run.status === 'idle';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={!saving}
      size="lg"
      title={t(list ? 'lists.import.title' : 'lists.sup.import.title')}
      description={list ? t('lists.import.into', { name: list.name }) : t('lists.sup.import.hint')}
      footer={
        run.status === 'failed' ? (
          <>
            <Button onClick={onClose}>{t('common.close')}</Button>
            <Button variant="primary" onClick={() => void save(run.rest, run.done)}>
              {t('lists.import.resume', { n: count(run.rest.reduce((k, c) => k + c.members.length, 0), lang) })}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!canSave}
              onClick={() => mapped && void save(list ? importCalls(mapped.members, mode) : suppressionCalls(mapped.members), 0)}
            >
              {t(list ? 'lists.import.submit' : 'lists.sup.import.submit', { n: count(n, lang) })}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-block">
        <Tabs
          label={t('lists.import.source')}
          value={source}
          onChange={(s) => !saving && run.status === 'idle' && setSource(s)}
          items={[
            { id: 'file', label: t('lists.import.source.file') },
            { id: 'paste', label: t('lists.import.source.paste') },
          ]}
        >
          {source === 'file' ? (
            <FileSource file={file} onPick={() => fileInput.current?.click()} disabled={run.status !== 'idle'} />
          ) : (
            <div className="flex flex-col gap-tight">
              <label htmlFor={pasteId} className="text-label font-medium">
                {t('lists.import.pasteLabel')}
              </label>
              <Textarea
                id={pasteId}
                rows={6}
                value={paste}
                disabled={run.status !== 'idle'}
                placeholder={t('lists.import.pastePlaceholder')}
                onChange={(e) => setPaste(e.target.value)}
                className="font-code text-caption"
              />
              <p className="text-caption text-text-muted">{t('lists.import.pasteHint')}</p>
            </div>
          )}
        </Tabs>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept=".csv,.tsv,.txt,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void pick(f);
          }}
        />

        {source === 'file' && file.status === 'ready' ? (
          <ColumnTable header={file.header} rows={file.rows} choices={choices} disabled={run.status !== 'idle'} onChange={setChoice} roles={list ? ROLES : SUPPRESSION_ROLES} />
        ) : null}

        {mapped ? (
          <>
            <div className="flex flex-wrap items-center gap-inline" aria-live="polite">
              <Badge tone="accent">{t('lists.import.count.valid', { n: count(n, lang) })}</Badge>
              <Badge tone={mapped.invalid ? 'warning' : 'neutral'}>{t('lists.import.count.invalid', { n: count(mapped.invalid, lang) })}</Badge>
              <Badge>{t('lists.import.count.duplicate', { n: count(mapped.duplicate, lang) })}</Badge>
            </div>
            {n > 0 ? <PreviewTable mapped={mapped} addressOnly={!list} /> : null}
            {list ? (
              <fieldset className="flex flex-col gap-tight" disabled={run.status !== 'idle'}>
                <legend className="pb-tight text-label font-medium">{t('lists.import.mode')}</legend>
                {(['add', 'replace'] as const).map((m) => (
                  <label key={m} className="flex items-center gap-inline text-body-sm">
                    <input type="radio" name="import-mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="size-4 accent-accent-default" />
                    {m === 'add' ? t('lists.import.mode.add') : t('lists.import.mode.replace', { n: count(list.memberCount, lang) })}
                  </label>
                ))}
              </fieldset>
            ) : null}
          </>
        ) : null}

        {problems.length ? (
          <ul role="alert" className="flex flex-col gap-hair text-body-sm text-status-error">
            {problems.map((p) => (
              <li key={p}>{t(`lists.import.problem.${p}` as Key)}</li>
            ))}
          </ul>
        ) : null}
        {run.status === 'saving' ? (
          <p role="status" className="text-body-sm text-text-muted">
            {t('lists.import.progress', { done: count(run.done, lang), total: count(run.total, lang) })}
          </p>
        ) : null}
        {run.status === 'failed' ? (
          <p role="alert" className="text-body-sm text-status-error">
            {t('lists.import.failed')} · {t(errorKey(run.error))}
            {run.done > 0 ? ` · ${t('lists.import.partial', { done: count(run.done, lang) })}` : ''}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function FileSource({ file, onPick, disabled }: { file: FileState; onPick: () => void; disabled: boolean }) {
  const { t, lang } = useT();
  if (file.status === 'ready') {
    return (
      <div className="flex flex-wrap items-center gap-inline text-body-sm">
        <span className="min-w-0 truncate font-medium" title={file.name}>
          {t('lists.import.fileName', { name: file.name, n: count(file.rows.length, lang) })}
        </span>
        {file.otherSheets ? <Badge tone="warning">{t('lists.import.otherSheets', { n: file.otherSheets })}</Badge> : null}
        <Button size="sm" onClick={onPick} disabled={disabled}>
          {t('lists.import.otherFile')}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-inline rounded-card border border-dashed border-border-default p-block">
      <Button icon={FileUp} onClick={onPick} loading={file.status === 'reading'} disabled={disabled}>
        {file.status === 'reading' ? t('lists.import.reading') : t('lists.import.pick')}
      </Button>
      <p className="text-caption text-text-muted">{t('lists.import.pickHint')}</p>
      {file.status === 'failed' ? (
        <p role="alert" className="text-body-sm text-status-error">
          {file.reason === 'read' ? t('lists.import.readFailed') : t('lists.import.noRows')}
        </p>
      ) : null}
    </div>
  );
}

function ColumnTable({
  header,
  rows,
  choices,
  disabled,
  onChange,
  roles,
}: {
  header: string[];
  rows: string[][];
  choices: ColumnChoice[];
  disabled: boolean;
  onChange: (i: number, next: Partial<ColumnChoice>) => void;
  roles: ColumnRole[];
}) {
  const { t } = useT();
  const column = (i: number) => header[i] || `#${i + 1}`;
  return (
    <section className="flex flex-col gap-tight">
      <h3 className="text-label font-medium">{t('lists.import.columns')}</h3>
      <div className="max-h-[240px] overflow-y-auto rounded-card border border-border-default">
        <table className="w-full table-fixed border-collapse text-body-sm">
          <thead className="sticky top-0 bg-bg-subtle">
            <tr className="border-b border-border-default text-left text-caption text-text-muted">
              <th scope="col" className="h-8 w-[30%] px-control font-medium">
                {t('lists.import.columnHeader')}
              </th>
              <th scope="col" className="h-8 w-[30%] px-control font-medium">
                {t('lists.import.columnSample')}
              </th>
              <th scope="col" className="h-8 px-control font-medium">
                {t('lists.import.columnRole')}
              </th>
            </tr>
          </thead>
          <tbody>
            {header.map((_, i) => {
              const c = choices[i];
              const sample = rows.find((r) => r[i]?.trim())?.[i] ?? '';
              return (
                <tr key={i} className={cx('border-b border-border-default last:border-b-0', c?.role === 'skip' && 'text-text-muted')}>
                  <td className="truncate px-control py-tight" title={column(i)}>
                    {column(i)}
                  </td>
                  <td className="truncate px-control py-tight text-text-muted" title={sample}>
                    {sample || '—'}
                  </td>
                  <td className="px-control py-tight">
                    <div className="flex items-center gap-inline">
                      <Select
                        size="sm"
                        aria-label={t('lists.import.roleOf', { column: column(i) })}
                        value={c?.role ?? 'skip'}
                        disabled={disabled}
                        onChange={(e) => onChange(i, { role: e.target.value as ColumnRole })}
                        className="w-[148px] shrink-0"
                      >
                        {roles.map((r) => (
                          <option key={r} value={r}>
                            {t(`lists.import.role.${r}` as Key)}
                          </option>
                        ))}
                      </Select>
                      {c?.role === 'field' ? (
                        <Input
                          size="sm"
                          aria-label={t('lists.import.fieldKey', { column: column(i) })}
                          value={c.key}
                          maxLength={64}
                          disabled={disabled}
                          invalid={!c.key.trim()}
                          onChange={(e) => onChange(i, { key: e.target.value })}
                          className="min-w-0 flex-1"
                        />
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PreviewTable({ mapped, addressOnly }: { mapped: MappedImport; addressOnly: boolean }) {
  const { t } = useT();
  const rows = mapped.members.slice(0, PREVIEW_ROWS);
  return (
    <section className="flex flex-col gap-tight">
      <h3 className="text-label font-medium">{t('lists.import.preview', { n: rows.length })}</h3>
      <div className="overflow-hidden rounded-card border border-border-default">
        <table className="w-full table-fixed border-collapse text-body-sm">
          <thead className="bg-bg-subtle">
            <tr className="border-b border-border-default text-left text-caption text-text-muted">
              <th scope="col" className={cx('h-8 px-control font-medium', !addressOnly && 'w-[38%]')}>
                {t('lists.col.email')}
              </th>
              {addressOnly ? null : (
                <>
                  <th scope="col" className="h-8 w-[22%] px-control font-medium">
                    {t('lists.col.memberName')}
                  </th>
                  <th scope="col" className="h-8 px-control font-medium">
                    {t('lists.col.fields')}
                  </th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const fields = Object.entries(m.fields)
                .map(([k, v]) => `${k}: ${v}`)
                .join(' · ');
              return (
                <tr key={m.email} className="border-b border-border-default last:border-b-0">
                  <td className="truncate px-control py-tight" title={m.email}>
                    {m.email}
                  </td>
                  {addressOnly ? null : (
                    <>
                      <td className="truncate px-control py-tight" title={m.name ?? ''}>
                        {m.name || '—'}
                      </td>
                      <td className="truncate px-control py-tight text-text-muted" title={fields}>
                        {fields || '—'}
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
