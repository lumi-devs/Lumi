import { describe, expect, it } from "vitest";
import { parseDateTimeInZone } from "../src/lib/server/validation.js";

function iso(value: Date | null | undefined): string | null | undefined {
  return value?.toISOString();
}

describe("parseDateTimeInZone", () => {
  it("treats empty input as no expiry", () => {
    expect(parseDateTimeInZone("", "Europe/Berlin")).toBeNull();
    expect(parseDateTimeInZone("   ", null)).toBeNull();
  });

  it("converts naive datetime-local values to UTC in the submitted timezone", () => {
    expect(iso(parseDateTimeInZone("2026-01-15T12:00", "UTC"))).toBe(
      "2026-01-15T12:00:00.000Z",
    );
    expect(iso(parseDateTimeInZone("2026-01-15T12:00", "Europe/Berlin"))).toBe(
      "2026-01-15T11:00:00.000Z",
    );
    expect(iso(parseDateTimeInZone("2026-07-15T12:00", "Europe/Berlin"))).toBe(
      "2026-07-15T10:00:00.000Z",
    );
    expect(
      iso(parseDateTimeInZone("2026-01-15T12:00", "America/New_York")),
    ).toBe("2026-01-15T17:00:00.000Z");
    expect(iso(parseDateTimeInZone("2026-01-15T12:00", "Asia/Kolkata"))).toBe(
      "2026-01-15T06:30:00.000Z",
    );
  });

  it("defaults to UTC when no timezone is submitted", () => {
    expect(iso(parseDateTimeInZone("2026-01-15T12:00", null))).toBe(
      "2026-01-15T12:00:00.000Z",
    );
    expect(iso(parseDateTimeInZone("2026-01-15T12:00", ""))).toBe(
      "2026-01-15T12:00:00.000Z",
    );
  });

  it("keeps an explicit offset from the submitted value", () => {
    expect(
      iso(parseDateTimeInZone("2026-01-15T12:00:00+02:00", "Europe/Berlin")),
    ).toBe("2026-01-15T10:00:00.000Z");
  });

  it("rejects invalid dates and unknown timezones", () => {
    expect(parseDateTimeInZone("2026-02-30T12:00", "UTC")).toBeUndefined();
    expect(parseDateTimeInZone("not-a-date", "UTC")).toBeUndefined();
    expect(
      parseDateTimeInZone("2026-01-15T12:00", "Mars/Olympus"),
    ).toBeUndefined();
  });
});
