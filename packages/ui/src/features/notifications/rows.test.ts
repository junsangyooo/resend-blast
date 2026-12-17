import { describe, expect, it } from 'vitest';
import type { Notification } from '@email-blast/api';
import { DICT } from '../../lib/i18n/dict';
import { notificationRows, notificationTitle } from './index';

const at = (min: number) => new Date(Date.UTC(2026, 11, 17, 9, 0) - min * 60_000).toISOString();
const note = (id: string, kind: Notification['kind'], min: number, extra: Partial<Notification> = {}): Notification => ({
  id,
  kind,
  title: `${id} · subject`,
  body: '',
  ref: null,
  alert: null,
  params: {},
  read: false,
  createdAt: at(min),
  ...extra,
});

describe('notificationRows', () => {
  it('merges repeated approval requests for the same item into the newest one', () => {
    const rows = notificationRows([
      note('a2', 'approval', 0, { ref: { type: 'approval', id: 'ap1' } }),
      note('s1', 'send', 5),
      note('a1', 'approval', 10, { ref: { type: 'approval', id: 'ap1' }, read: true }),
      note('b1', 'approval', 20, { ref: { type: 'approval', id: 'ap2' } }),
    ]);
    expect(rows.map((r) => (r.type === 'one' ? [r.n.id, r.ids] : null))).toEqual([
      ['a2', ['a2', 'a1']],
      ['s1', ['s1']],
      ['b1', ['b1']],
    ]);
  });
  it('groups new mail that arrived within an hour, one row per group', () => {
    const rows = notificationRows([
      note('m1', 'mail', 0),
      note('m2', 'mail', 20, { read: true }),
      note('m3', 'mail', 50),
      note('m4', 'mail', 200),
      note('x', 'send', 210),
      note('m5', 'mail', 220),
    ]);
    expect(rows.map((r) => (r.type === 'mail' ? ['mail', r.ids, r.read] : [r.n.id, r.ids, r.read]))).toEqual([
      ['mail', ['m1', 'm2', 'm3'], false],
      ['m4', ['m4'], false],
      ['x', ['x'], false],
      ['m5', ['m5'], false],
    ]);
  });
});

describe('notificationTitle', () => {
  const t = (key: string, vars?: Record<string, string | number>) =>
    (DICT.ko[key as keyof (typeof DICT)['ko']] as string).replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ''));
  it('a cleared alert says 해제 with its short title, not the old numbers', () => {
    const n = note('n', 'alert', 0, { title: 'ai_budget_warning', alert: 'ai_budget_warning', params: { percent: 82, resolved: 1 } });
    expect(notificationTitle(n, t as never, 'ko')).toBe('AI 예산 소진 임박 · 해제');
    expect(notificationTitle({ ...n, params: { percent: 82 } }, t as never, 'ko')).toBe('AI 예산 82% 사용');
  });
});
