import {
  countZalgo,
  findInvites,
  findLinks,
  isHostAllowed,
  safeRegexTest,
} from "@lumi/module-kit";
import { durationLabel } from "../../shared/ui-text.js";
import type { AutomodConfig } from "./config.js";
import { type AutomodRuleId, ruleSettings } from "./rules.js";

const EmojiPattern = /<a?:\w+:\d+>|[\u{1f300}-\u{1faff}\u{2600}-\u{27bf}]/gu;

const TextMentionPattern = /<@!?\d+>|<@&\d+>/g;

/** Counts user/role mentions in raw text for dry runs. */
export function countTextMentions(content: string): number {
  const mentions = content.match(TextMentionPattern)?.length ?? 0;
  return mentions + (/@everyone|@here/.test(content) ? 1 : 0);
}

export interface FilterSubject {
  readonly content: string;
  /** User and role mentions, plus one when `@everyone`/`@here` is used. */
  readonly mentions: number;
  readonly attachments: number;
}

export interface RuleMatch {
  readonly rule: AutomodRuleId;
  /** Rule-specific detail, e.g. the matched term or a match count. */
  readonly detail: string;
}

export interface FilterEvaluation {
  readonly matches: readonly RuleMatch[];
  /** Heat contributed by this message for rules that still punish. */
  readonly heat: number;
  readonly deleteMessage: boolean;
  readonly alert: boolean;
  readonly log: boolean;
  /** True when at least one matched rule still escalates. */
  readonly punish: boolean;
  /** Log-facing reason list, e.g. `term:raid` or `invite`. */
  readonly reasons: readonly string[];
}

function reasonFor(match: RuleMatch): string {
  return match.rule === "term" ? `term:${match.detail}` : match.rule;
}

export function applyFilters(
  subject: FilterSubject,
  config: AutomodConfig,
): FilterEvaluation {
  const content = subject.content;
  const lower = content.toLowerCase();
  const matches: RuleMatch[] = [];
  let heat = config.perMessage + config.perMention * subject.mentions;
  let extraHeat = 0;

  const cache = new Map<AutomodRuleId, ReturnType<typeof ruleSettings>>();
  const rule = (id: AutomodRuleId) => {
    const found = cache.get(id) ?? ruleSettings(config, id);
    cache.set(id, found);
    return found;
  };

  if (rule("term").enabled) {
    for (const term of config.terms) {
      if (term.length > 0 && lower.includes(term.toLowerCase())) {
        matches.push({ rule: "term", detail: term });
      }
    }
  }

  if (rule("regex").enabled) {
    for (const pattern of config.regexRules) {
      if (safeRegexTest(pattern, content)) {
        matches.push({ rule: "regex", detail: pattern });
      }
    }
  }

  if (config.blockInvites && rule("invite").enabled) {
    const blocked = findInvites(content).filter(
      (code) => !config.inviteAllowlist.includes(code),
    );
    if (blocked.length > 0) {
      matches.push({ rule: "invite", detail: `${blocked.length}` });
    }
  }

  if (config.blockLinks && rule("link").enabled) {
    const blocked = findLinks(content).filter(
      (url) => !isHostAllowed(url, config.linkAllowlist),
    );
    if (blocked.length > 0) {
      matches.push({ rule: "link", detail: `${blocked.length}` });
      if (rule("link").punish) extraHeat += config.perLink * blocked.length;
    }
  }

  if (
    config.maxMentions > 0 &&
    subject.mentions > config.maxMentions &&
    rule("mentions").enabled
  ) {
    matches.push({ rule: "mentions", detail: `${subject.mentions}` });
  }

  if (config.maxCapsPercent > 0 && rule("caps").enabled) {
    const letters = content.replace(/[^\p{L}]/gu, "");
    if (letters.length >= config.capsMinLength) {
      const caps = content.replace(/[^\p{Lu}]/gu, "").length;
      const ratio = (caps / letters.length) * 100;
      if (ratio >= config.maxCapsPercent) {
        matches.push({ rule: "caps", detail: `${Math.round(ratio)}` });
      }
    }
  }

  const combining = countZalgo(content);
  if (config.perZalgo > 0 && combining > 5 && rule("zalgo").enabled) {
    matches.push({ rule: "zalgo", detail: `${combining}` });
    if (rule("zalgo").punish) extraHeat += config.perZalgo;
  }

  const emoji = content.match(EmojiPattern)?.length ?? 0;
  if (config.perEmoji > 0 && emoji > 0) {
    extraHeat += config.perEmoji * Math.min(emoji, 10);
  }

  if (config.perAttachment > 0 && subject.attachments > 0) {
    extraHeat += config.perAttachment * subject.attachments;
  }

  const punishing = matches.filter((match) => rule(match.rule).punish);
  heat += extraHeat + config.perFilterHit * punishing.length;

  return {
    matches,
    heat,
    deleteMessage: matches.some((match) => rule(match.rule).delete),
    alert: matches.some((match) => rule(match.rule).alert),
    log: matches.some((match) => rule(match.rule).log),
    punish: punishing.length > 0,
    reasons: matches.map(reasonFor),
  };
}

export type FilterTimeoutPunishment = {
  readonly kind: "filter-timeout";
  readonly minutes: number;
  readonly reason: string;
};

export type HeatPunishment =
  | { readonly kind: "quarantine"; readonly reason: string }
  | {
      readonly kind: "timeout";
      readonly minutes: number;
      readonly reason: string;
    }
  | { readonly kind: "warn"; readonly reason: string };

export type AutomodPunishment = FilterTimeoutPunishment | HeatPunishment;

/**
 * The filter timeout always takes precedence over heat escalation, matching the
 * order the message listener has always applied.
 */
export function selectFilterTimeout(
  config: AutomodConfig,
  evaluation: FilterEvaluation,
): FilterTimeoutPunishment | null {
  if (
    config.filterTimeoutMinutes <= 0 ||
    !evaluation.punish ||
    evaluation.matches.length === 0
  ) {
    return null;
  }
  return {
    kind: "filter-timeout",
    minutes: config.filterTimeoutMinutes,
    reason: `Automod filter: ${evaluation.reasons.join(", ")}`,
  };
}

/** Picks the single heat escalation that applies, most severe first. */
export function selectHeatPunishment(
  config: AutomodConfig,
  heat: number,
  previousHeat: number,
): HeatPunishment | null {
  const reason = `Automod heat ${heat}`;
  if (config.quarantineThreshold > 0 && heat >= config.quarantineThreshold) {
    return { kind: "quarantine", reason };
  }
  if (config.timeoutThreshold > 0 && heat >= config.timeoutThreshold) {
    return { kind: "timeout", minutes: config.timeoutMinutes, reason };
  }
  if (
    config.warnThreshold > 0 &&
    heat >= config.warnThreshold &&
    previousHeat < config.warnThreshold
  ) {
    return { kind: "warn", reason };
  }
  return null;
}

export interface DryRunResult {
  readonly evaluation: FilterEvaluation;
  /** Heat for this message only. */
  readonly heat: number;
  /** Stored heat plus this message once the decayed state is applied. */
  readonly totalHeat: number;
  readonly plan: readonly string[];
}

/**
 * Classifies a sample message without mutating heat, deleting anything, or
 * recording a case. Used by `/automod preview`.
 */
export function dryRunAutomod(
  config: AutomodConfig,
  subject: FilterSubject,
  memberHeat: number,
): DryRunResult {
  const evaluation = applyFilters(subject, config);
  const totalHeat = memberHeat + evaluation.heat;
  const plan: string[] = [];

  if (evaluation.matches.length === 0) {
    plan.push("No rule matches; nothing would happen.");
  } else {
    plan.push(
      evaluation.deleteMessage
        ? "The message would be deleted."
        : "The message would stay up.",
    );
    if (evaluation.alert) {
      plan.push("The channel would get an automod alert.");
    }
    if (evaluation.log) {
      plan.push("The hit would be written to the security log.");
    }
  }

  const filterTimeout = selectFilterTimeout(config, evaluation);
  if (filterTimeout) {
    plan.push(
      `Filter timeout: ${durationLabel(filterTimeout.minutes)} with a moderation case.`,
    );
  }

  const heatPunishment = selectHeatPunishment(config, totalHeat, memberHeat);
  if (heatPunishment) {
    switch (heatPunishment.kind) {
      case "quarantine":
        plan.push(`Heat ${totalHeat} would quarantine the member.`);
        break;
      case "timeout":
        plan.push(
          `Heat ${totalHeat} would time out the member for ${durationLabel(heatPunishment.minutes)}.`,
        );
        break;
      case "warn":
        plan.push(`Heat ${totalHeat} would trigger an automod warning.`);
        break;
    }
  } else if (evaluation.matches.length > 0) {
    plan.push(`Heat ${totalHeat} stays below every punishment threshold.`);
  }

  return {
    evaluation,
    heat: evaluation.heat,
    totalHeat,
    plan,
  };
}
