import { describe, expect, it } from 'vitest';
import { SUPPRESSION_BATCH_MAX } from '@email-blast/api';
import { applyImportColumns, guessImportColumns } from '@email-blast/core/import-parser';
import { choicesFrom, fitsList, importCalls, mappingProblems, suppressionCalls, suppressionProblems, toImportColumns, type ColumnChoice } from './importMap';

const header = ['Email', '이름', '회사', '직책', '부서', '메모'];

describe('import column mapping', () => {
  it('starts from the header guess: email, name, company and title chosen, the rest skipped', () => {
    const choices = choicesFrom(guessImportColumns(header), header);
    expect(choices.map((c) => c.role)).toEqual(['email', 'name', 'company', 'title', 'skip', 'skip']);
    expect(mappingProblems(choices)).toEqual([]);
  });

  it('keeps a sign-up source column as the field source', () => {
    const withSource = ['Email', '이름', '가입 경로', '메모'];
    const choices = choicesFrom(guessImportColumns(withSource), withSource);
    expect(choices).toEqual([
      { role: 'email', key: 'Email' },
      { role: 'name', key: '이름' },
      { role: 'field', key: 'source' },
      { role: 'skip', key: '메모' },
    ]);
    const english = ['email', 'Sign-up source', 'utm_source'];
    expect(choicesFrom(guessImportColumns(english), english).map((c) => c.role)).toEqual(['email', 'field', 'skip']);
    const mapped = applyImportColumns([['kim@example.com', '김하나', '웹사이트', '']], toImportColumns(choices));
    expect(mapped.members[0]?.fields).toEqual({ source: '웹사이트' });
  });

  it('keeps a chosen extra column under its field name, next to company and title', () => {
    const choices: ColumnChoice[] = choicesFrom(guessImportColumns(header), header);
    choices[4] = { role: 'field', key: '부서' };
    const mapped = applyImportColumns([['kim@example.com', '김하나', 'Studio A', '팀장', '디자인', '메모 1']], toImportColumns(choices));
    expect(mapped.members).toEqual([{ email: 'kim@example.com', name: '김하나', fields: { company: 'Studio A', title: '팀장', 부서: '디자인' } }]);
  });

  it('names what blocks the import', () => {
    const c = (role: ColumnChoice['role'], key = ''): ColumnChoice => ({ role, key });
    expect(mappingProblems([c('name'), c('skip')])).toEqual(['no_email']);
    expect(mappingProblems([c('email'), c('email'), c('name'), c('name')])).toEqual(['many_email', 'many_name']);
    expect(mappingProblems([c('email'), c('field', '  ')])).toEqual(['field_key']);
    expect(mappingProblems([c('email'), c('field', 'company'), c('company')])).toEqual(['field_dup']);
    expect(mappingProblems([c('email'), ...Array.from({ length: 31 }, (_, i) => c('field', `f${i}`))])).toEqual(['too_many_fields']);
  });

  it('checks the list size the way the Worker does (current + new for add)', () => {
    expect(fitsList(45_000, 5_000, 'add')).toBe(true);
    expect(fitsList(45_000, 5_001, 'add')).toBe(false);
    expect(fitsList(45_000, 50_000, 'replace')).toBe(true);
  });

  it('sends at most 10,000 per call; replace empties the list on the first call only', () => {
    const members = Array.from({ length: 23_000 }, (_, i) => ({ email: `p${i}@example.com`, name: null, fields: {} }));
    const calls = importCalls(members, 'replace');
    expect(calls.map((c) => [c.mode, c.members.length])).toEqual([
      ['replace', 10_000],
      ['add', 10_000],
      ['add', 3_000],
    ]);
    expect(importCalls(members.slice(0, 5), 'add')).toEqual([{ mode: 'add', members: members.slice(0, 5) }]);
  });

  it('imports into suppressions by address only, in batch calls of at most 10,000', () => {
    const choices: ColumnChoice[] = [
      { role: 'email', key: 'Email' },
      { role: 'field', key: '' },
      { role: 'name', key: '이름' },
      { role: 'name', key: '성' },
    ];
    expect(mappingProblems(choices)).toEqual(['many_name', 'field_key']);
    expect(suppressionProblems(choices)).toEqual([]);
    expect(suppressionProblems([{ role: 'name', key: '이름' }])).toEqual(['no_email']);
    const members = Array.from({ length: 23_000 }, (_, i) => ({ email: `p${i}@example.com`, name: null, fields: {} }));
    const calls = suppressionCalls(members);
    expect(SUPPRESSION_BATCH_MAX).toBe(10_000);
    expect(calls.map((c) => [c.mode, c.members.length])).toEqual([
      ['add', 10_000],
      ['add', 10_000],
      ['add', 3_000],
    ]);
    expect(calls.flatMap((c) => c.members)).toEqual(members);
    expect(suppressionCalls(members.slice(0, 19))).toEqual([{ mode: 'add', members: members.slice(0, 19) }]);
    expect(suppressionCalls([])).toEqual([]);
  });
});
