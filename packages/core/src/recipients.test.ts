import { describe, it, expect } from "vitest";
import { isEmail, isValidEmail, parseRecipientGrid } from "./recipients";

describe("parseRecipientGrid — multi-source name+email mapping", () => {
  it("탭 구분 (엑셀·구글시트·노션): 이름<TAB>이메일", () => {
    const r = parseRecipientGrid("홍길동\thong@example.com\n김철수\tkim@example.org");
    expect(r.rows).toEqual([
      { email: "hong@example.com", name: "홍길동" },
      { email: "kim@example.org", name: "김철수" },
    ]);
    expect(r.ignored).toEqual([]);
  });

  it("탭 구분, 이메일이 앞 칸이어도 인식 (이메일<TAB>이름)", () => {
    const r = parseRecipientGrid("hong@example.com\t홍길동");
    expect(r.rows).toEqual([{ email: "hong@example.com", name: "홍길동" }]);
  });

  it("마크다운 표: 헤더줄·구분줄 스킵하고 본문만", () => {
    const md = [
      "| 이름 | 이메일 |",
      "| --- | --- |",
      "| 홍길동 | hong@example.com |",
      "| 김철수 | kim@example.org |",
    ].join("\n");
    const r = parseRecipientGrid(md);
    expect(r.rows).toEqual([
      { email: "hong@example.com", name: "홍길동" },
      { email: "kim@example.org", name: "김철수" },
    ]);
    expect(r.ignored).toEqual([]);
  });

  it("쉼표(CSV) 구분 + 영문 헤더 스킵", () => {
    const csv = "name,email\nJohn Doe,john@example.com\nJane,jane@example.net";
    const r = parseRecipientGrid(csv);
    expect(r.rows).toEqual([
      { email: "john@example.com", name: "John Doe" },
      { email: "jane@example.net", name: "Jane" },
    ]);
  });

  it("'이름 <이메일>' 평문 (구분자 없음) — 공백 폴백", () => {
    const r = parseRecipientGrid("홍길동 <hong@example.com>");
    expect(r.rows).toEqual([{ email: "hong@example.com", name: "홍길동" }]);
  });

  it("공백 폴백에서 여러 단어 이름 보존", () => {
    const r = parseRecipientGrid("John Smith jsmith@example.com");
    expect(r.rows).toEqual([{ email: "jsmith@example.com", name: "John Smith" }]);
  });

  it("이메일만 있는 줄도 처리 (이름 없음)", () => {
    const r = parseRecipientGrid("solo@example.com");
    expect(r.rows).toEqual([{ email: "solo@example.com" }]);
  });

  it("이메일 없는 줄은 ignored, 이메일 소문자 정규화", () => {
    const r = parseRecipientGrid("Hong@Example.com\n그냥 텍스트 줄");
    expect(r.rows).toEqual([{ email: "hong@example.com", name: undefined }]);
    expect(r.ignored).toHaveLength(1);
    expect(r.ignored[0].line).toContain("그냥 텍스트");
  });

  it("이메일 기준 중복 제거 (첫 이름 보존)", () => {
    const r = parseRecipientGrid("홍길동\thong@example.com\nHong\tHONG@example.com");
    expect(r.rows).toEqual([{ email: "hong@example.com", name: "홍길동" }]);
    expect(r.duplicates).toEqual(["hong@example.com"]);
  });

  it("형식오류 이메일은 ignored", () => {
    const r = parseRecipientGrid("홍길동\tnot-an-email");
    expect(r.rows).toEqual([]);
    expect(r.ignored).toHaveLength(1);
  });

  it("한 줄에 이메일 여러 개 → 각각 한 행 (손실 없음)", () => {
    const r = parseRecipientGrid("a@example.net c@example.org");
    expect(r.rows).toEqual([{ email: "a@example.net" }, { email: "c@example.org" }]);
  });

  it("탭 구분에 이메일 2개여도 둘 다 보존 (이름은 모호하면 생략)", () => {
    // The tab-joined 'Alice <alice@example.com>' cell gets the angle-name, and the extra email isn't lost either.
    const r = parseRecipientGrid("Alice <alice@example.com>\tbob@example.net");
    expect(r.rows.map((x) => x.email).sort()).toEqual(["alice@example.com", "bob@example.net"]);
  });

  it("빈 입력 → 빈 결과", () => {
    const r = parseRecipientGrid("");
    expect(r.rows).toEqual([]);
    expect(r.ignored).toEqual([]);
    expect(r.duplicates).toEqual([]);
  });

  it("CRLF 줄바꿈 처리", () => {
    const r = parseRecipientGrid("홍길동\thong@example.com\r\n김철수\tkim@example.net");
    expect(r.rows).toEqual([
      { email: "hong@example.com", name: "홍길동" },
      { email: "kim@example.net", name: "김철수" },
    ]);
  });
});

describe("email address rule (one rule for the Worker, host, agent tools and screens)", () => {
  it("isEmail takes the address exactly as given", () => {
    expect(isEmail("jiwoo.lee@example.org")).toBe(true);
    expect(isEmail(" jiwoo.lee@example.org")).toBe(false);
    expect(isEmail("a<b@example.com")).toBe(false);
    expect(isEmail("no-at.example.com")).toBe(false);
    expect(isEmail("a@localhost")).toBe(false);
    expect(isEmail(`${"a".repeat(310)}@example.com`)).toBe(false);
    expect(isEmail(`${"a".repeat(64)}@example.com`)).toBe(true);
    expect(isEmail(`${"a".repeat(65)}@example.com`)).toBe(false);
    expect(isEmail(`a@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(63)}.${"e".repeat(57)}.com`)).toBe(false); // 255
    expect(isEmail("o'brien+news@mail.example.org")).toBe(true);
    expect(isEmail("홍길동@예시.한국")).toBe(true);
    expect(isEmail(42)).toBe(false);
    expect(isEmail(null)).toBe(false);
  });
  it("refuses what a carrier refuses, so a list import drops it instead of a send failing a batch on it", () => {
    for (const bad of ["a..b@example.org", ".a@example.org", "a.@example.org", "a@example..org", "a@-example.org", "a@example-.org", "a@.example.org", "a@example.org.", "a[b]@example.org", "a\\b@example.org", "a@b@example.org", "@example.org"]) {
      expect(isEmail(bad), bad).toBe(false);
    }
    const r = parseRecipientGrid("Kim\ta..b@example.org\nLee\tlee@example.org");
    expect(r.rows).toEqual([{ email: "lee@example.org", name: "Lee" }]);
    expect(r.ignored).toHaveLength(1);
  });
  it("isValidEmail checks typed text trimmed", () => {
    expect(isValidEmail("  Jiwoo.Lee@Example.org ")).toBe(true);
    expect(isValidEmail("jiwoo lee@example.org")).toBe(false);
  });
});
