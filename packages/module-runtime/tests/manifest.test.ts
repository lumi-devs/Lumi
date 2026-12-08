import { describe, expect, it } from "vitest";
import { validateManifest } from "../src/manifest.js";

const base = {
  apiVersion: 2,
  name: "afk",
  displayName: "AFK",
  emoji: "💤",
  description: "Set AFK status",
  version: "2.0.0",
  entry: "index.ts",
};

describe("validateManifest", () => {
  it("accepts a flat module manifest with an entry", () => {
    expect(validateManifest(base).entry).toBe("index.ts");
  });

  it("accepts an optional category", () => {
    expect(validateManifest({ ...base, category: "Utility" }).category).toBe(
      "Utility",
    );
    expect(validateManifest(base).category).toBeUndefined();
    expect(() => validateManifest({ ...base, category: "" })).toThrow();
    expect(() =>
      validateManifest({ ...base, category: "x".repeat(33) }),
    ).toThrow();
  });

  it("requires an entry", () => {
    const { entry: _entry, ...withoutEntry } = base;
    expect(() => validateManifest(withoutEntry)).toThrow();
  });

  it("accepts dependencies, conflicts, and capabilities", () => {
    const manifest = validateManifest({
      ...base,
      dependencies: { info: "^2.0.0" },
      requirements: ["lodash@^4.17.21"],
      conflicts: ["afk-legacy"],
      capabilities: [
        {
          name: "afk",
          version: "2.0.0",
          provides: ["utility.afk"],
        },
      ],
    });

    expect(manifest.dependencies).toEqual({ info: "^2.0.0" });
    expect(manifest.conflicts).toEqual(["afk-legacy"]);
    expect(manifest.capabilities[0]?.provides).toEqual(["utility.afk"]);
  });

  it("rejects malformed capabilities", () => {
    expect(() =>
      validateManifest({
        ...base,
        capabilities: [{ name: "afk", version: "2.0.0" }],
      }),
    ).toThrow();
  });

  it("rejects unknown keys instead of silently dropping them", () => {
    expect(() => validateManifest({ ...base, requirement: ["lodash"] })).toThrow();
    expect(() =>
      validateManifest({
        ...base,
        configFields: [
          { key: "x", label: "X", type: "string", defaultValue: 1 },
        ],
      }),
    ).toThrow();
    expect(() =>
      validateManifest({
        ...base,
        capabilities: [
          { name: "afk", version: "2.0.0", provides: [], owner: "x" },
        ],
      }),
    ).toThrow();
  });

  it("rejects dependencies whose range cannot be parsed", () => {
    for (const range of ["", " ", "banana", "^x"]) {
      expect(() =>
        validateManifest({ ...base, dependencies: { info: range } }),
      ).toThrow();
    }
    expect(() =>
      validateManifest({ ...base, minBotVersion: "banana" }),
    ).toThrow();
  });

  it("rejects unsafe config keys", () => {
    expect(() =>
      validateManifest({ ...base, configKey: "__proto__" }),
    ).toThrow();
    expect(() =>
      validateManifest({
        ...base,
        configFields: [{ key: "__proto__", label: "X", type: "string" }],
      }),
    ).toThrow();
  });

  it("rejects invalid dependency and conflict names", () => {
    expect(() =>
      validateManifest({ ...base, dependencies: { "../x": "^1.0.0" } }),
    ).toThrow();
    expect(() =>
      validateManifest({ ...base, conflicts: ["Bad Name"] }),
    ).toThrow();
  });

  it("rejects non-JS entry paths", () => {
    expect(() => validateManifest({ ...base, entry: "index.json" })).toThrow();
  });

  it("rejects unsafe entry paths", () => {
    expect(() =>
      validateManifest({ ...base, entry: "../outside.ts" }),
    ).toThrow();
  });

  it("accepts optional minBotVersion, maxBotVersion, and endUserDataStatement", () => {
    const manifest = validateManifest({
      ...base,
      minBotVersion: "2.0.0",
      maxBotVersion: "<3.0.0",
      endUserDataStatement: "Stores AFK status messages per user.",
    });
    expect(manifest.minBotVersion).toBe("2.0.0");
    expect(manifest.maxBotVersion).toBe("<3.0.0");
    expect(manifest.endUserDataStatement).toBe(
      "Stores AFK status messages per user.",
    );

    expect(() =>
      validateManifest({ ...base, endUserDataStatement: "x".repeat(1001) }),
    ).toThrow();
    expect(() => validateManifest({ ...base, minBotVersion: "" })).toThrow();
  });
});
