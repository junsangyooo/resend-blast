/**
 * Schedule time-zone helpers — shared by client and server.
 *
 * Scheduling uses ONE configured IANA time zone (e.g. "Asia/Seoul", "America/New_York"), passed in by
 * the caller. All storage is UTC ISO; conversion goes through Intl.DateTimeFormat for that zone, so
 * the result never depends on the server's or the browser's local time zone, and zones with daylight
 * saving time get the right offset for each date. The "kst" names are historical; they mean
 * "the schedule zone".
 *
 * An invalid time zone name throws a RangeError (a configuration error) — check with isValidTimeZone.
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

type WallParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Wall-clock parts of instant `ms` in `timeZone`. */
function wallParts(ms: number, timeZone: string): WallParts {
  const out: WallParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const p of formatterFor(timeZone).formatToParts(new Date(ms))) {
    if (p.type in out) (out as Record<string, number>)[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0; // some engines print midnight as 24 even with h23
  return out;
}

/** Offset of `timeZone` from UTC at instant `ms`, in milliseconds (positive = ahead of UTC). */
function offsetMsAt(ms: number, timeZone: string): number {
  const w = wallParts(ms, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const wholeSecond = ms - (((ms % 1000) + 1000) % 1000);
  return asUtc - wholeSecond;
}

/** Whether `timeZone` is an IANA zone name this runtime knows (the host and the Worker check settings with it). */
export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Offset of `timeZone` from UTC at `at`, in minutes (Asia/Seoul = 540, America/New_York = -300 or -240). */
export function zoneOffsetMinutes(timeZone: string, at: Date = new Date()): number {
  return Math.round(offsetMsAt(at.getTime(), timeZone) / 60000);
}

/** Minutes → "UTC+9" / "UTC-5:30". */
export function formatUtcOffset(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const a = Math.abs(minutes);
  return `UTC${sign}${Math.floor(a / 60)}${a % 60 ? `:${String(a % 60).padStart(2, "0")}` : ""}`;
}

/** "UTC+9" / "UTC-4" — the zone's offset at `at` (tooltip text for the zone label). */
export function utcOffsetLabel(timeZone: string, at: Date = new Date()): string {
  return formatUtcOffset(zoneOffsetMinutes(timeZone, at));
}

/**
 * "2026-11-12" + "09:30" (schedule-zone wall clock) → Date (absolute instant). Invalid → null.
 * A wall time skipped by a DST change (e.g. 02:30 on the spring-forward day) does not exist → null.
 * A wall time that occurs twice (fall-back hour) resolves to the earlier instant.
 */
export function kstInputToDate(date: string, time: string, timeZone: string): Date | null {
  const d = DATE_RE.exec(String(date ?? "").trim());
  const t = TIME_RE.exec(String(time ?? "").trim());
  if (!d || !t) return null;
  const [y, mo, da] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const [hh, mi] = [Number(t[1]), Number(t[2])];
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || hh > 23 || mi > 59) return null;
  const wallAsUtc = Date.UTC(y, mo - 1, da, hh, mi);
  // The offset can only be the one in force a day before or a day after (zones change at most once per day),
  // so try both and keep the candidates that read back as the requested wall clock.
  const candidates = new Set([
    wallAsUtc - offsetMsAt(wallAsUtc - DAY_MS, timeZone),
    wallAsUtc - offsetMsAt(wallAsUtc + DAY_MS, timeZone),
  ]);
  let best: number | null = null;
  for (const ms of candidates) {
    // Also rejects overflow like 02-31 (Date.UTC silently rolls over).
    const back = toKstParts(new Date(ms), timeZone);
    if (back.date !== `${d[1]}-${d[2]}-${d[3]}` || back.time !== `${t[1]}:${t[2]}`) continue;
    if (best === null || ms < best) best = ms;
  }
  return best === null ? null : new Date(best);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Date → schedule-zone wall clock parts for <input type=date/time>. */
export function toKstParts(d: Date, timeZone: string): { date: string; time: string } {
  const w = wallParts(d.getTime(), timeZone);
  return {
    date: `${w.year}-${pad(w.month)}-${pad(w.day)}`,
    time: `${pad(w.hour)}:${pad(w.minute)}`,
  };
}
