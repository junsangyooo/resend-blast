import { describe, it, expect } from "vitest";
import { buildFromGrid } from "./import-parser";

describe("buildFromGrid — 고정 헤더 + 정해진 동의어만 인식", () => {
  it("email + name 인식", () => {
    const r = buildFromGrid([
      ["email", "name"],
      ["a@example.net", "Jane Doe"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toEqual([{ email: "a@example.net", name: "Jane Doe" }]);
    expect(r.fields).toEqual({ email: true, name: true, company: false, title: false });
  });

  it("대소문자 무관 (Email/Name)", () => {
    const r = buildFromGrid([
      ["Email", "Name"],
      ["a@example.net", "Jane"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toEqual([{ email: "a@example.net", name: "Jane" }]);
  });

  it("company/title 도 인식해 Recipient 에 부착", () => {
    const r = buildFromGrid([
      ["email", "name", "company", "title"],
      ["a@example.net", "Jane", "Acme", "Director"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toEqual([{ email: "a@example.net", name: "Jane", company: "Acme", title: "Director" }]);
    expect(r.fields).toEqual({ email: true, name: true, company: true, title: true });
  });

  it("정해진 동의어·한글 헤더를 인식한다 (붙여넣기와 같은 기준)", () => {
    const r = buildFromGrid([
      ["\uFEFF이메일", "성함", "소속", "직책"],
      ["a@example.net", "제인", "Acme", "Director"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toEqual([{ email: "a@example.net", name: "제인", company: "Acme", title: "Director" }]);
  });

  it("목록에 없는 헤더는 추측하지 않는다", () => {
    const r = buildFromGrid([
      ["연락처", "누구"],
      ["a@example.net", "Jane"],
    ]);
    expect(r.ok).toBe(false);
  });

  it("email 열이 없으면 에러", () => {
    const r = buildFromGrid([
      ["name", "company"],
      ["Jane", "Acme"],
    ]);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.error).toContain("email");
  });

  it("name 열이 없으면 email 만으로 진행 (fields.name=false)", () => {
    const r = buildFromGrid([
      ["email"],
      ["a@example.net"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toEqual([{ email: "a@example.net" }]);
    expect(r.fields.name).toBe(false);
  });

  it("이메일이 비었거나 형식 오류인 행은 건너뛰고 skipped 로 집계", () => {
    const r = buildFromGrid([
      ["email", "name"],
      ["not-an-email", "X"],
      ["", "Y"],
      ["ok@example.com", "Z"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toEqual([{ email: "ok@example.com", name: "Z" }]);
    expect(r.skipped).toBe(2);
  });

  it("완전히 빈 행은 skipped 집계 없이 건너뜀", () => {
    const r = buildFromGrid([
      ["email", "name"],
      ["", ""],
      ["ok@example.com", "Z"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toHaveLength(1);
    expect(r.skipped).toBe(0);
  });

  it("빈 그리드는 에러", () => {
    const r = buildFromGrid([]);
    expect(r.ok).toBe(false);
  });

  it("otherSheetNames 인자를 결과에 그대로 전달", () => {
    const r = buildFromGrid([
      ["email"],
      ["a@example.net"],
    ], ["Sheet2", "Sheet3"]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.otherSheetNames).toEqual(["Sheet2", "Sheet3"]);
  });

  it("인식되지 않는 다른 헤더는 무시", () => {
    const r = buildFromGrid([
      ["email", "부서", "name"],
      ["a@example.net", "개발팀", "Jane"],
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.recipients).toEqual([{ email: "a@example.net", name: "Jane" }]);
  });
});

import { decodeCsv } from "./import-parser";
describe("decodeCsv", () => {
  it("reads UTF-8 and falls back to CP949", () => {
    expect(decodeCsv(new TextEncoder().encode("이메일,이름").buffer as ArrayBuffer)).toBe("이메일,이름");
    // "이름" in CP949/EUC-KR
    const cp949 = new Uint8Array([0xc0, 0xcc, 0xb8, 0xa7]);
    expect(decodeCsv(cp949.buffer)).toBe("이름");
  });
});

import { applyImportColumns, guessImportColumns, readImportGrid } from "./import-parser";
describe("column mapping", () => {
  it("guesses email/name/company/title from the header and skips other columns", () => {
    expect(guessImportColumns(["이메일", "성명", "부서", "Company", "직함", "E-mail"])).toEqual([
      { role: "email" },
      { role: "name" },
      { role: "skip" },
      { role: "field", key: "company" },
      { role: "field", key: "title" },
      { role: "skip" },
    ]);
  });

  it("maps rows with the chosen columns, counting invalid and duplicate rows", () => {
    const r = applyImportColumns(
      [
        ["Kim@Example.com", "김하나", "Studio A", "팀장"],
        ["", "이름만", "", ""],
        ["not-an-address", "x", "", ""],
        ["a<b>@example.com", "x", "", ""],
        ["kim@example.com", "두 번째", "", ""],
        ["", "", "", ""],
        ["lee@example.net", "", "", ""],
      ],
      [{ role: "email" }, { role: "name" }, { role: "field", key: "company" }, { role: "field", key: "team role" }],
    );
    expect(r.members).toEqual([
      { email: "kim@example.com", name: "김하나", fields: { company: "Studio A", "team role": "팀장" } },
      { email: "lee@example.net", name: null, fields: {} },
    ]);
    expect(r.invalid).toBe(3);
    expect(r.duplicate).toBe(1);
  });

  it("without an email column every non-blank row is invalid", () => {
    expect(applyImportColumns([["a@example.com"]], [{ role: "skip" }])).toEqual({ members: [], invalid: 1, duplicate: 0 });
    // Strict at import: an address a carrier refuses is counted invalid here, not failed later in a send.
    expect(applyImportColumns([["a..b@example.com"], ["ok@example.com"]], [{ role: "email" }])).toMatchObject({ invalid: 1, members: [{ email: "ok@example.com" }] });
  });

  it("reads the first sheet of a CSV file as text cells", async () => {
    const file = new File(["email,name\nkim@example.com,Kim\n\n"], "list.csv", { type: "text/csv" });
    expect(await readImportGrid(file)).toEqual({ grid: [["email", "name"], ["kim@example.com", "Kim"]], otherSheetNames: [] });
  });
});

import * as XLSX from "xlsx";
import { excelDateText, fixDateColumns, looksLikeDateHeader } from "./import-parser";

/** An .xlsx File from rows; `formats` sets a number format on a cell ("B2" → "yyyy-mm-dd"). */
function xlsxFile(rows: unknown[][], formats: Record<string, string> = {}, date1904 = false): File {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  for (const [ref, z] of Object.entries(formats)) (ws[ref] as XLSX.CellObject).z = z;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  if (date1904) wb.Workbook = { WBProps: { date1904: true } };
  return new File([XLSX.write(wb, { type: "array", bookType: "xlsx" })], "list.xlsx");
}

describe("dates in imports (Excel keeps a date as a day count)", () => {
  it("CSV cells stay as written: dates, times and leading zeros are not parsed into numbers", async () => {
    const csv = "email,가입일,요청일시,생일,우편번호,전화\nkim@example.com,2026-11-02,2026-11-02 14:30,05-17,04524,01012345678\n";
    const sheet = await readImportGrid(new File([csv], "list.csv", { type: "text/csv" }));
    // Before: 46328 · 46328.604166666664 · 37028 (2001-05-17) · 4524 · 1012345678.
    expect(sheet?.grid[1]).toEqual(["kim@example.com", "2026-11-02", "2026-11-02 14:30", "05-17", "04524", "01012345678"]);
  });

  it("CSV: a bare serial number in a date column becomes a date; elsewhere it stays a number", async () => {
    const csv = "email,가입일,created_at,금액,memo\nkim@example.com,46328,46328.6041666667,46328,46328\n";
    const sheet = await readImportGrid(new File([csv], "list.csv", { type: "text/csv" }));
    expect(sheet?.grid[1]).toEqual(["kim@example.com", "2026-11-02", "2026-11-02 14:30", "46328", "46328"]);
  });

  it("XLSX date cells become YYYY-MM-DD (with HH:mm when the format shows the time) in any column", async () => {
    const file = xlsxFile(
      [
        ["email", "가입일", "요청일시", "memo", "시각", "금액"],
        ["kim@example.com", 46328, 46328.6041666667, 46328.2, 0.6041666667, 12000],
      ],
      // m/d/yy is Excel's built-in short date (format 14): read as 11/2/26 without the fix.
      { B2: "m/d/yy", C2: "yyyy-mm-dd hh:mm", D2: 'yyyy"년" m"월" d"일"', E2: "h:mm" },
    );
    const sheet = await readImportGrid(file);
    // Before: 46328 · 46328.6041666667 · 46328.2 · 0.6041666667 · 12000.
    expect(sheet?.grid[1]).toEqual(["kim@example.com", "2026-11-02", "2026-11-02 14:30", "2026-11-02", "14:30", "12000"]);
  });

  it("XLSX: a General-format serial in a date column becomes a date, other number columns stay", async () => {
    const file = xlsxFile([
      ["email", "Signup date", "생일", "우편번호", "plain"],
      ["kim@example.com", 46328, 33010, 4524, 46328],
    ]);
    expect((await readImportGrid(file))?.grid[1]).toEqual(["kim@example.com", "2026-11-02", "1990-05-17", "4524", "46328"]);
  });

  it("XLSX from a 1904-date workbook (old Mac Excel) counts from 1904", async () => {
    const file = xlsxFile([["email", "가입일"], ["kim@example.com", 44866]], { B2: "yyyy-mm-dd" }, true);
    expect((await readImportGrid(file))?.grid[1]).toEqual(["kim@example.com", "2026-11-02"]);
  });

  it("tells date headers from the rest", () => {
    for (const h of ["가입일", "요청일", "생일", "생년월일", "등록 일자", "요청일시", "날짜", "가입일(KST)", "Date", "date", "Birthday", "DOB",
      "signup_date", "signupDate", "Sign-up date", "created_at", "createdAt", "joined", "Joined on", "Created", "Last update", "datetime"]) {
      expect(looksLikeDateHeader(h), h).toBe(true);
    }
    for (const h of ["이메일", "메일", "모바일", "파일", "요일", "일자리", "일시불", "금액", "우편번호", "email", "Candidate", "validated",
      "Phone", "add on", "Company", "Name", "time", ""]) {
      expect(looksLikeDateHeader(h), h).toBe(false);
    }
  });

  it("converts only bare serials of 1927–2099 in date columns", () => {
    const grid = [
      ["email", "가입일", "생일", "가입 연도", "금액"],
      ["a@example.com", "46328", "1990", "2026", "46328"],
      ["b@example.com", "2026-11-02", "900517", "", "1200"],
      ["c@example.com", "46328.5", "20261102", "", ""],
      ["d@example.com", "46328.99999", "", "", ""],
    ];
    expect(fixDateColumns(grid)).toEqual([
      ["email", "가입일", "생일", "가입 연도", "금액"],
      ["a@example.com", "2026-11-02", "1990", "2026", "46328"],
      ["b@example.com", "2026-11-02", "900517", "", "1200"],
      ["c@example.com", "2026-11-02 12:00", "20261102", "", ""],
      ["d@example.com", "2026-11-03", "", "", ""],
    ]);
    const plain = [["email", "memo"], ["a@example.com", "46328"]];
    expect(fixDateColumns(plain)).toBe(plain);
  });

  it("formats a serial: date only, with the time of day, or always with the time", () => {
    expect(excelDateText(46328)).toBe("2026-11-02");
    expect(excelDateText(46328.6041666667)).toBe("2026-11-02 14:30");
    expect(excelDateText(46328, "always")).toBe("2026-11-02 00:00");
    expect(excelDateText(46328.6041666667, "never")).toBe("2026-11-02");
    expect(excelDateText(1, "auto", true)).toBe("1904-01-02");
  });
});
