import { describe, it, expect } from "vitest";
import {
  kstInputToDate, toKstParts, utcOffsetLabel, zoneOffsetMinutes, formatUtcOffset, isValidTimeZone,
} from "./kst";

const NY = "America/New_York";

describe("schedule zone with DST (America/New_York)", () => {
  // 2026: DST starts Sun Mar 8 02:00 EST (→ 03:00 EDT), ends Sun Nov 1 02:00 EDT (→ 01:00 EST).
  it("uses the offset in force on each date", () => {
    expect(kstInputToDate("2026-03-07", "18:00", NY)!.toISOString()).toBe("2026-03-07T23:00:00.000Z"); // EST, UTC-5
    expect(kstInputToDate("2026-03-09", "18:00", NY)!.toISOString()).toBe("2026-03-09T22:00:00.000Z"); // EDT, UTC-4
    expect(kstInputToDate("2026-07-01", "09:00", NY)!.toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(kstInputToDate("2026-12-01", "09:00", NY)!.toISOString()).toBe("2026-12-01T14:00:00.000Z");
  });

  it("handles the switch day itself", () => {
    expect(kstInputToDate("2026-03-08", "01:59", NY)!.toISOString()).toBe("2026-03-08T06:59:00.000Z");
    expect(kstInputToDate("2026-03-08", "03:00", NY)!.toISOString()).toBe("2026-03-08T07:00:00.000Z");
    expect(kstInputToDate("2026-11-01", "03:00", NY)!.toISOString()).toBe("2026-11-01T08:00:00.000Z");
  });

  it("rejects a wall time skipped by spring-forward", () => {
    expect(kstInputToDate("2026-03-08", "02:00", NY)).toBeNull();
    expect(kstInputToDate("2026-03-08", "02:30", NY)).toBeNull();
  });

  it("resolves a repeated fall-back wall time to the earlier instant", () => {
    expect(kstInputToDate("2026-11-01", "01:30", NY)!.toISOString()).toBe("2026-11-01T05:30:00.000Z"); // 01:30 EDT
    // East of UTC too (Europe/Berlin falls back Oct 25 03:00 CEST → 02:00 CET).
    expect(kstInputToDate("2026-10-25", "02:30", "Europe/Berlin")!.toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("round-trips across the change", () => {
    for (const [date, time] of [["2026-03-07", "23:45"], ["2026-03-08", "04:10"], ["2026-11-01", "00:30"], ["2026-11-01", "23:59"]]) {
      expect(toKstParts(kstInputToDate(date, time, NY)!, NY)).toEqual({ date, time });
    }
    // Both 01:30 instants on fall-back day read as 01:30.
    expect(toKstParts(new Date("2026-11-01T06:30:00.000Z"), NY)).toEqual({ date: "2026-11-01", time: "01:30" });
  });

  it("reports offset labels per date", () => {
    expect(zoneOffsetMinutes(NY, new Date("2026-01-15T12:00:00Z"))).toBe(-300);
    expect(zoneOffsetMinutes(NY, new Date("2026-07-15T12:00:00Z"))).toBe(-240);
    expect(utcOffsetLabel(NY, new Date("2026-01-15T12:00:00Z"))).toBe("UTC-5");
    expect(utcOffsetLabel(NY, new Date("2026-07-15T12:00:00Z"))).toBe("UTC-4");
  });
});

describe("schedule zone helpers", () => {
  it("formats fixed and fractional offsets", () => {
    expect(utcOffsetLabel("Asia/Seoul")).toBe("UTC+9");
    expect(utcOffsetLabel("Asia/Kolkata")).toBe("UTC+5:30");
    expect(utcOffsetLabel("UTC")).toBe("UTC+0");
    expect(formatUtcOffset(-570)).toBe("UTC-9:30");
  });
  it("does not depend on the process time zone", () => {
    // Same instant for Seoul whatever TZ the runtime has.
    expect(kstInputToDate("2026-06-01", "00:00", "Asia/Seoul")!.toISOString()).toBe("2026-05-31T15:00:00.000Z");
  });
  it("validates zone names", () => {
    expect(isValidTimeZone("Asia/Seoul")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone("A".repeat(65))).toBe(false);
    expect(() => kstInputToDate("2026-06-01", "00:00", "Mars/Olympus")).toThrow(RangeError);
  });
});
