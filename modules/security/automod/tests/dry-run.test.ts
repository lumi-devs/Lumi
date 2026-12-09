import { describe, expect, it } from "vitest";
import { AutomodConfigSchema } from "../config.js";
import {
  applyFilters,
  countTextMentions,
  dryRunAutomod,
  selectFilterTimeout,
  selectHeatPunishment,
} from "../detect.js";
import { setRuleToggle } from "../rules.js";

function config(overrides: Record<string, unknown> = {}) {
  return AutomodConfigSchema.parse(overrides);
}

const mention = "<@111111111111111111>";

describe("automod filter classification", () => {
  it("classifies terms, regex, and mentions and keeps the legacy reason format", () => {
    const evaluation = applyFilters(
      {
        content: `raid incoming ${mention} ${mention} ${mention} ${mention}`,
        mentions: 4,
        attachments: 0,
      },
      config({
        terms: ["raid"],
        regexRules: ["incoming"],
        maxMentions: 2,
        perFilterHit: 10,
      }),
    );

    expect(evaluation.matches.map((match) => match.rule)).toEqual([
      "term",
      "regex",
      "mentions",
    ]);
    expect(evaluation.reasons).toEqual([
      "term:raid",
      "regex",
      "mentions",
    ]);
    expect(evaluation.heat).toBe(30);
    expect(evaluation.deleteMessage).toBe(true);
    expect(evaluation.log).toBe(true);
    expect(evaluation.alert).toBe(false);
    expect(evaluation.punish).toBe(true);
  });

  it("counts heat from base, link, and attachment settings", () => {
    const evaluation = applyFilters(
      { content: "see https://example.com/x", mentions: 1, attachments: 2 },
      config({
        perMessage: 2,
        perMention: 3,
        perLink: 4,
        perAttachment: 5,
        blockLinks: true,
        perFilterHit: 10,
      }),
    );

    // 2 base + 3 mention + 4 link + 10 attachments + 10 filter hit
    expect(evaluation.heat).toBe(29);
    expect(evaluation.reasons).toEqual(["link"]);
  });

  it("honours per-rule delete, log, alert, and punish toggles", () => {
    let settings = config({ terms: ["raid"] });
    settings = setRuleToggle(settings, "term", "delete", false);
    settings = setRuleToggle(settings, "term", "alert", true);
    settings = setRuleToggle(settings, "term", "log", false);
    settings = setRuleToggle(settings, "term", "punish", false);

    const evaluation = applyFilters(
      { content: "raid", mentions: 0, attachments: 0 },
      settings,
    );

    expect(evaluation.deleteMessage).toBe(false);
    expect(evaluation.alert).toBe(true);
    expect(evaluation.log).toBe(false);
    expect(evaluation.punish).toBe(false);
    // The only match no longer punishes, so neither the filter hit nor the
    // filter timeout applies.
    expect(evaluation.heat).toBe(0);
    expect(
      selectFilterTimeout({ ...settings, filterTimeoutMinutes: 10 }, evaluation),
    ).toBeNull();
  });

  it("skips disabled rules entirely", () => {
    let settings = config({ terms: ["raid"] });
    settings = setRuleToggle(settings, "term", "enabled", false);

    const evaluation = applyFilters(
      { content: "raid", mentions: 0, attachments: 0 },
      settings,
    );

    expect(evaluation.matches).toEqual([]);
    expect(evaluation.heat).toBe(0);
  });

  it("counts mentions in preview text", () => {
    expect(countTextMentions("hi")).toBe(0);
    expect(countTextMentions(`<@!123> <@&456> ${mention}`)).toBe(3);
    expect(countTextMentions("@everyone hello")).toBe(1);
  });
});

describe("automod punishment selection", () => {
  it("prefers the filter timeout over heat escalation", () => {
    const settings = config({
      terms: ["raid"],
      filterTimeoutMinutes: 5,
      warnThreshold: 5,
    });
    const evaluation = applyFilters(
      { content: "raid", mentions: 0, attachments: 0 },
      settings,
    );
    const punishment = selectFilterTimeout(settings, evaluation);
    expect(punishment).toEqual({
      kind: "filter-timeout",
      minutes: 5,
      reason: "Automod filter: term:raid",
    });
  });

  it("escalates quarantine before timeout and warn", () => {
    const settings = config({
      warnThreshold: 5,
      timeoutThreshold: 10,
      quarantineThreshold: 20,
      timeoutMinutes: 15,
    });

    expect(selectHeatPunishment(settings, 25, 0)).toEqual({
      kind: "quarantine",
      reason: "Automod heat 25",
    });
    expect(selectHeatPunishment(settings, 12, 0)).toEqual({
      kind: "timeout",
      minutes: 15,
      reason: "Automod heat 12",
    });
    expect(selectHeatPunishment(settings, 6, 0)).toEqual({
      kind: "warn",
      reason: "Automod heat 6",
    });
    // A member already above the warn threshold is not warned again.
    expect(selectHeatPunishment(settings, 6, 6)).toBeNull();
  });
});

describe("automod dry run", () => {
  it("explains what would happen without side effects", () => {
    const settings = config({
      terms: ["raid"],
      filterTimeoutMinutes: 10,
      timeoutThreshold: 40,
      perFilterHit: 10,
    });
    const result = dryRunAutomod(
      settings,
      { content: "raid raid", mentions: 0, attachments: 0 },
      35,
    );

    expect(result.heat).toBe(10);
    expect(result.totalHeat).toBe(45);
    expect(result.evaluation.matches).toHaveLength(1);
    expect(result.plan).toEqual([
      "The message would be deleted.",
      "The hit would be written to the security log.",
      "Filter timeout: 10 minutes with a moderation case.",
      "Heat 45 would time out the member for 10 minutes.",
    ]);
  });

  it("reports a clean message", () => {
    const result = dryRunAutomod(
      config({}),
      { content: "hello", mentions: 0, attachments: 0 },
      0,
    );
    expect(result.plan).toEqual(["No rule matches; nothing would happen."]);
    expect(result.totalHeat).toBe(0);
  });
});
