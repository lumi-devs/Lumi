import { describe, expect, it } from "vitest";
import { parseUserIds } from "../helpers.js";

describe("parseUserIds", () => {
  it("keeps bare snowflakes", () => {
    expect(parseUserIds("123456789012345678")).toEqual([
      "123456789012345678",
    ]);
    expect(
      parseUserIds("123456789012345678, 987654321098765432"),
    ).toEqual(["123456789012345678", "987654321098765432"]);
  });

  it("extracts both mention forms", () => {
    expect(
      parseUserIds("<@123456789012345678> <@!987654321098765432>"),
    ).toEqual(["123456789012345678", "987654321098765432"]);
  });

  it("deduplicates mentions and bare ids", () => {
    expect(
      parseUserIds("<@123456789012345678> 123456789012345678"),
    ).toEqual(["123456789012345678"]);
  });

  it("drops junk tokens", () => {
    expect(parseUserIds("everyone <@123> nope 12345")).toEqual([]);
  });
});
