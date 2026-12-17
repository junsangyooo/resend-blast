/** Numbers, money, sizes, dates and times in the screen's language: the one place that picks the locale. */
import { utcOffsetLabel } from '@email-blast/core/kst';
import type { Lang } from './i18n';

export const localeOf = (lang: Lang) => (lang === 'ko' ? 'ko-KR' : 'en-US');

/** 10:42 (24-hour clock). */
export function clockTime(d: Date, lang: Lang): string {
  return d.toLocaleTimeString(localeOf(lang), { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** List time: today → 10:42, yesterday → 어제, this year → 12월 14일, older → 2025. 3. 2. */
export function listTime(iso: string, lang: Lang, yesterday: string, now = new Date()): string {
  const d = new Date(iso);
  const locale = localeOf(lang);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, now)) return clockTime(d, lang);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return yesterday;
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(locale, { year: 'numeric', month: 'numeric', day: 'numeric' });
}

/** Reader time: 오늘 10:42 / Today 10:42, otherwise full date and time. */
export function readerTime(iso: string, lang: Lang, now = new Date()): string {
  const d = new Date(iso);
  const time = clockTime(d, lang);
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `${lang === 'ko' ? '오늘' : 'Today'} ${time}`;
  return `${d.toLocaleDateString(localeOf(lang), { year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric' })} ${time}`;
}

export function fileSize(bytes: number, lang: Lang): string {
  const unit = (n: number, u: string) => `${n.toLocaleString(localeOf(lang), { maximumFractionDigits: n < 10 ? 1 : 0 })} ${u}`;
  if (bytes < 1024) return unit(bytes, 'B');
  if (bytes < 1024 * 1024) return unit(bytes / 1024, 'KB');
  return unit(bytes / (1024 * 1024), 'MB');
}

export function initial(name: string | null, address: string): string {
  const s = (name || address).trim();
  return s ? Array.from(s)[0].toUpperCase() : '?';
}

/** 1,240; `maxFraction` caps the digits after the point (the locale default, 3, otherwise). */
export function count(n: number, lang: Lang, maxFraction?: number): string {
  return n.toLocaleString(localeOf(lang), maxFraction === undefined ? undefined : { maximumFractionDigits: maxFraction });
}

/** $0.42; amounts under a cent keep four decimals ($0.0031) so a small task does not read as free. */
export function usd(n: number, lang: Lang): string {
  return n.toLocaleString(localeOf(lang), {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: n > 0 && n < 0.01 ? 4 : 2,
  });
}

/** 2026. 12. 17. / Dec 17, 2026 */
export function dateOnly(iso: string, lang: Lang): string {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(localeOf(lang), { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
}

/** A calendar day ('2026-12-17', already in the workspace zone) as 12월 17일 / Dec 17, with no zone shift. */
export function dayLabel(day: string, lang: Lang): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(localeOf(lang), { month: 'short', day: 'numeric', timeZone: 'UTC' }) : day;
}

/**
 * 12월 17일 09:30 / Dec 17, 09:30 (with the year when not this year) on the wall clock of `timeZone`
 * (a schedule picked in the workspace zone); the person's own zone when absent.
 */
export function dateTime(iso: string, lang: Lang, timeZone?: string, now = new Date()): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const year = (x: Date) => new Intl.DateTimeFormat('en', { year: 'numeric', timeZone }).format(x);
  return d.toLocaleString(localeOf(lang), {
    year: year(d) !== year(now) ? 'numeric' : undefined,
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  });
}

/** Asia/Seoul · UTC+9 */
export function zoneLabel(timeZone: string, at = new Date()): string {
  try {
    return `${timeZone} · ${utcOffsetLabel(timeZone, at)}`;
  } catch {
    return timeZone;
  }
}

/** IANA zones the runtime knows for a zone picker (UTC always listed), with `current` first when the runtime lacks it. */
export function zoneList(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const list = all.includes('UTC') ? all : ['UTC', ...all];
  return list.includes(current) ? list : [current, ...list];
}
