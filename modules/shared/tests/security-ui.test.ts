import { describe, expect, it } from "vitest";
import {
  counterStoreLabel,
  gateLabel,
  responseLabel,
  thresholdLabel,
} from "../../shared/security-ui.ts";
import {
  countLabel,
  durationLabel,
  knownRoleMentions,
  windowLabel,
} from "../../shared/ui-text.ts";

describe("security status labels", () => {
  it("names every response in plain words", () => {
    expect(responseLabel("log")).toBe("Log only");
    expect(responseLabel("revoke-trust")).toBe("Revoke trust");
  });

  it("marks a degraded counter store with the shared glyph", () => {
    expect(counterStoreLabel(true)).toContain("●");
    expect(counterStoreLabel(false)).toContain("◐ Degraded");
  });

  it("reads thresholds as limit per window", () => {
    expect(thresholdLabel(5, 60, "Quarantine")).toBe(
      "5 per minute → Quarantine",
    );
    expect(thresholdLabel(3, 30, "Kick")).toBe("3 per 30 seconds → Kick");
  });

  it("renders disabled gates as off", () => {
    expect(gateLabel(false, "Kick")).toBe("Off");
    expect(gateLabel(true, "Kick")).toBe("Kick");
  });

  it("formats counts and durations without jargon", () => {
    expect(countLabel(1, "role")).toBe("1 role");
    expect(countLabel(3, "role")).toBe("3 roles");
    expect(durationLabel(30)).toBe("30 minutes");
    expect(durationLabel(60)).toBe("1 hour");
    expect(windowLabel(600)).toBe("10 minutes");
    expect(knownRoleMentions([])).toBe("None");
  });
});
