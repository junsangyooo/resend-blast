import { describe, expect, it } from 'vitest';
import { clockTime, count, fileSize, initial, listTime, readerTime, zoneList } from './format';

const now = new Date(2026, 11, 17, 15, 0);

describe('listTime', () => {
  it('today → time, yesterday → word, this year → month and day, older → full date', () => {
    expect(listTime(new Date(2026, 11, 17, 9, 5).toISOString(), 'ko', '어제', now)).toMatch(/09:05/);
    expect(listTime(new Date(2026, 11, 16, 23, 0).toISOString(), 'ko', '어제', now)).toBe('어제');
    expect(listTime(new Date(2026, 11, 16, 23, 0).toISOString(), 'en', 'Yesterday', now)).toBe('Yesterday');
    expect(listTime(new Date(2026, 2, 3).toISOString(), 'ko', '어제', now)).toBe('3월 3일');
    expect(listTime(new Date(2026, 2, 3).toISOString(), 'en', 'Yesterday', now)).toBe('Mar 3');
    expect(listTime(new Date(2025, 2, 2).toISOString(), 'ko', '어제', now)).toBe('2025. 3. 2.');
    expect(listTime(new Date(2025, 2, 2).toISOString(), 'en', 'Yesterday', now)).toBe('3/2/2025');
  });
  it('yesterday works across a month boundary', () => {
    const first = new Date(2026, 11, 1, 8, 0);
    expect(listTime(new Date(2026, 10, 30, 20, 0).toISOString(), 'ko', '어제', first)).toBe('어제');
  });
});

describe('readerTime', () => {
  it('today gets the day word, older dates the date', () => {
    expect(readerTime(new Date(2026, 11, 17, 10, 42).toISOString(), 'ko', now)).toBe('오늘 10:42');
    expect(readerTime(new Date(2026, 11, 17, 10, 42).toISOString(), 'en', now)).toBe('Today 10:42');
    expect(readerTime(new Date(2026, 11, 14, 9, 0).toISOString(), 'en', now)).toBe('Dec 14 09:00');
    expect(readerTime(new Date(2025, 0, 2, 9, 0).toISOString(), 'en', now)).toBe('Jan 2, 2025 09:00');
  });
});

describe('fileSize', () => {
  it('uses B, KB and MB with one decimal under 10', () => {
    expect(fileSize(720, 'en')).toBe('720 B');
    expect(fileSize(1536, 'en')).toBe('1.5 KB');
    expect(fileSize(182 * 1024, 'ko')).toBe('182 KB');
    expect(fileSize(3.25 * 1024 * 1024, 'en')).toBe('3.3 MB');
  });
});

describe('initial', () => {
  it('first letter of the name, else of the address, upper-cased', () => {
    expect(initial('이하린', 'harin@example.com')).toBe('이');
    expect(initial(null, 'no-reply@example.com')).toBe('N');
    expect(initial('  ', '')).toBe('?');
  });
});

describe('count', () => {
  it('groups thousands per language; the fraction limit is optional', () => {
    expect(count(12345, 'ko')).toBe('12,345');
    expect(count(12345, 'en')).toBe('12,345');
    expect(count(12.3456, 'en', 2)).toBe('12.35');
    expect(count(2, 'en', 2)).toBe('2');
  });
});

describe('clockTime', () => {
  it('24-hour hours and minutes', () => {
    expect(clockTime(new Date(2026, 0, 2, 15, 4), 'en')).toBe('15:04');
  });
});

describe('zoneList', () => {
  it('always has UTC and puts a zone the list lacks first', () => {
    expect(zoneList('Asia/Seoul')).toContain('UTC');
    expect(zoneList('Asia/Seoul').filter((z) => z === 'Asia/Seoul')).toHaveLength(1);
    expect(zoneList('Etc/Unlisted')[0]).toBe('Etc/Unlisted');
  });
});
