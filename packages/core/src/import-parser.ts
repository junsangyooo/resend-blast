/**
 * CSV / XLSX import parser. Client-side only (so the roster never passes through the server).
 *
 * Header recognition (case- and whitespace-insensitive): a column matching one of the synonyms below is used.
 *  email (required) · name (recommended) · company (optional) · title (optional). Other columns are ignored.
 * Only the first sheet is read, even if there are several.
 * CSV encoding: UTF-8 first; if it is not UTF-8, read as CP949 (EUC-KR, the Korean Excel default).
 * Cells are read as the text the person sees; dates stay dates, not Excel day counts (see readImportGrid).
 */
import * as XLSX from "xlsx";
import { isValidEmail, type Recipient } from "./recipients";

const HEADER_SYNONYMS = {
  email: ["email", "e-mail", "mail", "email address", "이메일", "메일", "이메일주소", "이메일 주소", "메일주소", "메일 주소"],
  name: ["name", "full name", "이름", "성명", "성함", "담당자", "참석자"],
  company: ["company", "organization", "org", "affiliation", "회사", "회사명", "소속", "기관", "기관명"],
  title: ["title", "position", "job title", "role", "직함", "직책", "직위", "직급"],
} as const;
type Field = keyof typeof HEADER_SYNONYMS;

export type ImportResult =
  | {
      ok: true;
      recipients: Recipient[];
      /** Number of data rows, excluding the header. */
      totalRows: number;
      /** Number of rows skipped because the email was empty or malformed. */
      skipped: number;
      /** Which field columns were found (email is always true when ok is true). */
      fields: Record<Field, boolean>;
      /** Names of the other sheets that were not read (only the first sheet is read, so the UI shows a notice if any). */
      otherSheetNames: string[];
    }
  | { ok: false; error: string };

function normalizeHeader(s: string): string {
  return String(s ?? "").replace(/^\uFEFF/, "").trim().toLowerCase().replace(/\s+/g, " ").replace(/[_*]/g, "");
}

/** Grid (including the header row) → ImportResult. */
export function buildFromGrid(rawGrid: unknown[][], otherSheetNames: string[] = []): ImportResult {
  const grid = rawGrid.map((r) => (r ?? []).map((c) => String(c ?? "").trim()));
  if (grid.length === 0) return { ok: false, error: "파일에서 데이터를 찾지 못했습니다" };

  const header = grid[0].map(normalizeHeader);
  const colIndex: Partial<Record<Field, number>> = {};
  for (const f of Object.keys(HEADER_SYNONYMS) as Field[]) {
    const names: readonly string[] = HEADER_SYNONYMS[f];
    const idx = header.findIndex((h) => names.includes(h));
    if (idx >= 0) colIndex[f] = idx;
  }

  if (colIndex.email === undefined) {
    return { ok: false, error: "이메일 열을 찾을 수 없습니다. 첫 행(머리글)에 'email' 또는 '이메일' 열이 있어야 해요." };
  }

  const recipients: Recipient[] = [];
  let skipped = 0;
  for (let i = 1; i < grid.length; i++) {
    const row = grid[i] ?? [];
    if (row.every((c) => !c)) continue; // skip fully empty rows (not counted as errors)
    const emailRaw = String(row[colIndex.email] ?? "").trim().toLowerCase();
    if (!emailRaw || !isValidEmail(emailRaw)) { skipped++; continue; }
    const rec: Recipient = { email: emailRaw };
    if (colIndex.name !== undefined) rec.name = String(row[colIndex.name] ?? "").trim() || undefined;
    if (colIndex.company !== undefined) rec.company = String(row[colIndex.company] ?? "").trim() || undefined;
    if (colIndex.title !== undefined) rec.title = String(row[colIndex.title] ?? "").trim() || undefined;
    recipients.push(rec);
  }

  return {
    ok: true,
    recipients,
    totalRows: grid.length - 1,
    skipped,
    fields: {
      email: true,
      name: colIndex.name !== undefined,
      company: colIndex.company !== undefined,
      title: colIndex.title !== undefined,
    },
    otherSheetNames,
  };
}

/** The first sheet of a file as text cells (header row first), and the names of the sheets not read. */
export interface ImportGrid {
  grid: string[][];
  otherSheetNames: string[];
}

/**
 * File → the first sheet as text (blank rows dropped). null when the file holds no sheet.
 *
 * Every cell stays the text the person sees: a CSV cell is never parsed (`2026-11-02` stays a date, `04524` keeps
 * its zero), an XLSX date cell becomes `YYYY-MM-DD` (`YYYY-MM-DD HH:mm` when its format shows the time) instead of
 * its serial number, and in a column whose header names a date a bare serial number becomes a date too
 * (see {@link fixDateColumns}).
 */
export async function readImportGrid(file: File): Promise<ImportGrid | null> {
  const buf = await file.arrayBuffer();
  const isCsv = /\.(csv|tsv|txt)$/i.test(file.name) || /csv|text\/plain/.test(file.type);
  // CSV: decode text ourselves — UTF-8 if valid, otherwise CP949 (Korean Excel's default "CSV" export). `raw`
  // keeps every cell as text (without it dates and zip codes turn into numbers). XLSX is binary and carries its
  // own encoding; `cellNF` keeps each cell's number format so date cells can be told apart.
  const wb = isCsv
    ? XLSX.read(decodeCsv(buf), { type: "string", raw: true })
    : XLSX.read(buf, { type: "array", codepage: 65001, cellNF: true });
  const first = wb.SheetNames[0];
  if (!first) return null;
  const date1904 = Boolean(wb.Workbook?.WBProps?.date1904);
  const sheet = wb.Sheets[first];
  if (!isCsv) datesAsText(sheet, date1904);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", blankrows: false });
  const grid = rows.map((r) => (r ?? []).map((c) => String(c ?? "").trim()));
  return { grid: fixDateColumns(grid, date1904), otherSheetNames: wb.SheetNames.slice(1) };
}

// ── Dates (Excel keeps a date as a day count: 46328 = 2026-11-02) ───────────────────────────────────────────

/** Bare numbers read as dates in a date column: 1927-05-18 … 2099-12-31 (4-digit years and yymmdd stay as they are). */
const DATE_SERIAL_MIN = 10_000;
const DATE_SERIAL_MAX = 73_050;

/** Korean headers ending in 일 that are not dates (이메일, 모바일, 파일, 스타일, 요일 …). */
const NOT_DATE_KO = /(메일|바일|파일|타일|요일)$/;
/** English words that contain "date" without being one. */
const NOT_DATE_EN = /candidat|validat|mandat|accommodat|consolidat|liquidat|intimidat/;
/** English header words that name a moment (created_at, joined, signup …). */
const DATE_WORDS = new Set([
  "date", "dates", "dated", "datetime", "timestamp", "birthday", "birthdate", "dob", "created", "joined", "signup",
  "signedup", "registered", "subscribed", "unsubscribed", "updated", "modified", "createdat", "updatedat", "joinedat",
]);

/**
 * Whether a header names a date: 날짜 · …일자 · …일시 · 가입일 · 요청일 · 생일 (any header ending in 일 except 이메일 and
 * the like), or date · birthday · signup_date · created_at · joinedOn · Created … A bracketed note is ignored
 * (`가입일(KST)`).
 */
export function looksLikeDateHeader(header: string): boolean {
  const h = String(header ?? "").replace(/^\uFEFF/, "").replace(/[([（【].*?[)\]）】]/g, "").trim();
  const ko = h.replace(/\s+/g, "");
  if (ko.includes("날짜") || /(일자|일시)$/.test(ko) || (ko.endsWith("일") && !NOT_DATE_KO.test(ko))) return true;
  const words = h
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const [before, last] = words.slice(-2);
  if (words.length > 1 && (last === "at" || (last === "on" && before?.endsWith("ed")))) return true;
  return words.some((w) => DATE_WORDS.has(w) || (w.includes("date") && !NOT_DATE_EN.test(w)));
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * An Excel date serial as `YYYY-MM-DD`, plus ` HH:mm` when `time` is 'always', or when 'auto' and it has a time of
 * day (to the nearest minute).
 */
export function excelDateText(serial: number, time: "always" | "auto" | "never" = "auto", date1904 = false): string {
  const minutes = Math.round(serial * 1440);
  const day = Math.floor(minutes / 1440);
  const ofDay = minutes - day * 1440;
  const date = XLSX.SSF.format("yyyy-mm-dd", day, { date1904 });
  return time === "always" || (time === "auto" && ofDay) ? `${date} ${pad(Math.floor(ofDay / 60))}:${pad(ofDay % 60)}` : date;
}

/** The codes of a number format without literal text: quoted strings, escapes and [..] colors/locales ([h] stays). */
const formatCodes = (fmt: string) => fmt.replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]/gi, "");

/** XLSX date cells (a number with a date format) → their date as text; time-only cells keep the text Excel shows. */
function datesAsText(sheet: XLSX.WorkSheet, date1904: boolean): void {
  for (const ref of Object.keys(sheet)) {
    if (ref.startsWith("!")) continue;
    const cell = sheet[ref] as XLSX.CellObject;
    if (cell.t !== "n" || typeof cell.v !== "number" || typeof cell.z !== "string" || !XLSX.SSF.is_date(cell.z) || cell.v < 0) continue;
    const codes = formatCodes(cell.z);
    const hasTime = /[hs]/i.test(codes);
    const hasDate = /[yd]/i.test(codes) || (!hasTime && /m/i.test(codes));
    const text = hasDate ? excelDateText(cell.v, hasTime ? "always" : "never", date1904) : (cell.w ?? "");
    if (!text) continue;
    sheet[ref] = { t: "s", v: text };
  }
}

/**
 * In columns whose header names a date ({@link looksLikeDateHeader}), a cell holding a bare Excel serial number
 * (a date column saved as General, or a CSV exported from such a sheet) becomes `YYYY-MM-DD` (`… HH:mm` with a
 * time of day). Numbers outside 1927–2099 and every other column stay as they are. The header row is kept.
 */
export function fixDateColumns(grid: string[][], date1904 = false): string[][] {
  const [header, ...rows] = grid;
  if (!header) return grid;
  const dateCols = header.flatMap((h, i) => (looksLikeDateHeader(h) ? [i] : []));
  if (!dateCols.length) return grid;
  return [
    header,
    ...rows.map((row) => {
      let out = row;
      for (const i of dateCols) {
        const v = row[i] ?? "";
        if (!/^\d+(\.\d+)?$/.test(v)) continue;
        const n = Number(v);
        if (n < DATE_SERIAL_MIN || n > DATE_SERIAL_MAX) continue;
        if (out === row) out = [...row];
        out[i] = excelDateText(n, "auto", date1904);
      }
      return out;
    }),
  ];
}

/** File → ImportResult. Reads only the first sheet. */
export async function analyzeImportFile(file: File): Promise<ImportResult> {
  const sheet = await readImportGrid(file);
  if (!sheet) return { ok: false, error: "파일에서 시트를 찾지 못했습니다" };
  return buildFromGrid(sheet.grid, sheet.otherSheetNames);
}

// ── Column mapping (the import screen lets the person check and change the guess) ───────────────────────

/** What one column holds. `field` keeps it in the member's fields under `key` ({{company}}, {{title}}). */
export type ImportColumn = { role: "email" } | { role: "name" } | { role: "field"; key: string } | { role: "skip" };

/** The first guess from the header: the email/name/company/title synonyms above; every other column is skipped. */
export function guessImportColumns(header: string[]): ImportColumn[] {
  const taken = new Set<Field>();
  return header.map((raw): ImportColumn => {
    const h = normalizeHeader(raw);
    for (const f of Object.keys(HEADER_SYNONYMS) as Field[]) {
      const names: readonly string[] = HEADER_SYNONYMS[f];
      if (taken.has(f) || !names.includes(h)) continue;
      taken.add(f);
      return f === "email" ? { role: "email" } : f === "name" ? { role: "name" } : { role: "field", key: f };
    }
    return { role: "skip" };
  });
}

export interface ImportMember {
  email: string;
  name: string | null;
  fields: Record<string, string>;
}

export interface MappedImport {
  members: ImportMember[];
  /** Non-blank rows whose email cell is empty or not an address. */
  invalid: number;
  /** Rows repeating an address of an earlier row (the first row wins). */
  duplicate: number;
}

/** Longest name and field value the list API stores. */
const NAME_MAX = 200;
const FIELD_VALUE_MAX = 1000;

/** Data rows (no header) → list members with the chosen columns. Without an email column every row is invalid. */
export function applyImportColumns(rows: string[][], columns: ImportColumn[]): MappedImport {
  const emailAt = columns.findIndex((c) => c.role === "email");
  const nameAt = columns.findIndex((c) => c.role === "name");
  const cell = (row: string[], i: number) => String(row[i] ?? "").trim();
  const seen = new Set<string>();
  const out: MappedImport = { members: [], invalid: 0, duplicate: 0 };
  for (const row of rows) {
    if (row.every((c) => !String(c ?? "").trim())) continue;
    const email = emailAt < 0 ? "" : cell(row, emailAt).toLowerCase();
    if (!email || !isValidEmail(email)) { out.invalid++; continue; }
    if (seen.has(email)) { out.duplicate++; continue; }
    seen.add(email);
    const fields: Record<string, string> = {};
    columns.forEach((c, i) => {
      if (c.role !== "field") return;
      const v = cell(row, i);
      if (v) fields[c.key] = v.slice(0, FIELD_VALUE_MAX);
    });
    out.members.push({ email, name: nameAt < 0 ? null : cell(row, nameAt).slice(0, NAME_MAX) || null, fields });
  }
  return out;
}

/** UTF-8 when the bytes are valid UTF-8, else EUC-KR/CP949. */
export function decodeCsv(buf: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, "");
  } catch {
    try { return new TextDecoder("euc-kr").decode(buf); } catch { return new TextDecoder("utf-8").decode(buf); }
  }
}
