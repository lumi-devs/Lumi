import { compileSafeRegex, isSnowflake } from "@lumi/module-kit";
import type {
  AutomodConfig,
  AutomodRuleSettings,
} from "./config.js";
import { AutomodLimits } from "./constants.js";

export const AutomodRuleIds = [
  "term",
  "regex",
  "invite",
  "link",
  "mentions",
  "caps",
  "zalgo",
  "duplicate",
  "similar",
] as const;

export type AutomodRuleId = (typeof AutomodRuleIds)[number];

export const AutomodRuleToggles = [
  "enabled",
  "alert",
  "log",
  "delete",
  "punish",
] as const;

export type AutomodRuleToggle = (typeof AutomodRuleToggles)[number];

export const AutomodExemptionKinds = ["role", "channel", "member"] as const;

export type AutomodExemptionKind = (typeof AutomodExemptionKinds)[number];

const DefaultRuleSettings: AutomodRuleSettings = {
  enabled: true,
  alert: false,
  log: true,
  delete: true,
  punish: true,
};

export interface AutomodRuleDefinition {
  readonly id: AutomodRuleId;
  readonly label: string;
  readonly describe: (config: AutomodConfig) => string;
}

export const AutomodRules: readonly AutomodRuleDefinition[] = [
  {
    id: "term",
    label: "Filter term",
    describe: (config) => `${config.terms.length} term(s)`,
  },
  {
    id: "regex",
    label: "Regex rule",
    describe: (config) => `${config.regexRules.length} pattern(s)`,
  },
  {
    id: "invite",
    label: "Discord invite",
    describe: (config) =>
      config.blockInvites
        ? `Blocked · ${config.inviteAllowlist.length} allowed code(s)`
        : "Off",
  },
  {
    id: "link",
    label: "Link",
    describe: (config) =>
      config.blockLinks
        ? `Blocked · ${config.linkAllowlist.length} allowed domain(s)`
        : "Off",
  },
  {
    id: "mentions",
    label: "Mention limit",
    describe: (config) =>
      config.maxMentions > 0
        ? `More than ${config.maxMentions} per message`
        : "Off",
  },
  {
    id: "caps",
    label: "Caps limit",
    describe: (config) =>
      config.maxCapsPercent > 0
        ? `At ${config.maxCapsPercent}% over ${config.capsMinLength} letters`
        : "Off",
  },
  {
    id: "zalgo",
    label: "Zalgo text",
    describe: (config) =>
      config.perZalgo > 0
        ? `+${config.perZalgo} heat above 5 combining marks`
        : "Off",
  },
  {
    id: "duplicate",
    label: "Duplicate message",
    describe: (config) =>
      config.perDuplicate > 0 ? `+${config.perDuplicate} heat` : "Off",
  },
  {
    id: "similar",
    label: "Similar message",
    describe: (config) =>
      config.perSimilar > 0
        ? `+${config.perSimilar} heat at ${Math.round(config.similarityThreshold * 100)}% similarity`
        : "Off",
  },
];

export function isAutomodRuleId(value: string): value is AutomodRuleId {
  return (AutomodRuleIds as readonly string[]).includes(value);
}

export function isAutomodRuleToggle(value: string): value is AutomodRuleToggle {
  return (AutomodRuleToggles as readonly string[]).includes(value);
}

export function isAutomodExemptionKind(
  value: string,
): value is AutomodExemptionKind {
  return (AutomodExemptionKinds as readonly string[]).includes(value);
}

export function ruleDefinition(id: AutomodRuleId): AutomodRuleDefinition {
  const found = AutomodRules.find((rule) => rule.id === id);
  if (!found) throw new Error(`Unknown automod rule: ${id}`);
  return found;
}

/** Resolves a rule's stored overrides against the defaults. */
export function ruleSettings(
  config: AutomodConfig,
  id: AutomodRuleId,
): AutomodRuleSettings {
  return config.rules[id] ?? DefaultRuleSettings;
}

export function toggleLabel(settings: AutomodRuleSettings): string {
  if (!settings.enabled) return "Disabled";
  const active = AutomodRuleToggles.filter(
    (toggle) => toggle !== "enabled" && settings[toggle],
  );
  return active.length > 0 ? active.join(" · ") : "Matches only";
}

export type ConfigMutation =
  | {
      readonly ok: true;
      readonly config: AutomodConfig;
      readonly detail: string;
    }
  | { readonly ok: false; readonly error: string };

function fail(error: string): ConfigMutation {
  return { ok: false, error };
}

function succeed(config: AutomodConfig, detail: string): ConfigMutation {
  return { ok: true, config, detail };
}

export function addTerm(config: AutomodConfig, raw: string): ConfigMutation {
  const term = raw.trim();
  if (term.length === 0) return fail("A term cannot be empty.");
  if (term.length > AutomodLimits.termLength) {
    return fail(
      `A term cannot be longer than ${AutomodLimits.termLength} characters.`,
    );
  }
  if (config.terms.length >= AutomodLimits.terms) {
    return fail(`This server already has ${AutomodLimits.terms} terms.`);
  }
  if (config.terms.some((entry) => entry.toLowerCase() === term.toLowerCase())) {
    return fail(`\`${term}\` is already filtered.`);
  }
  return succeed(
    { ...config, terms: [...config.terms, term] },
    `Added term \`${term}\`.`,
  );
}

export function removeTerm(config: AutomodConfig, raw: string): ConfigMutation {
  const term = raw.trim();
  const next = config.terms.filter(
    (entry) => entry.toLowerCase() !== term.toLowerCase(),
  );
  if (next.length === config.terms.length) {
    return fail(`\`${term}\` is not a filtered term.`);
  }
  return succeed({ ...config, terms: next }, `Removed term \`${term}\`.`);
}

export function addRegexRule(
  config: AutomodConfig,
  raw: string,
): ConfigMutation {
  const pattern = raw.trim();
  if (pattern.length === 0) return fail("A regex pattern cannot be empty.");
  if (config.regexRules.length >= AutomodLimits.regexRules) {
    return fail(`This server already has ${AutomodLimits.regexRules} patterns.`);
  }
  if (config.regexRules.includes(pattern)) {
    return fail(`\`${pattern}\` is already a regex rule.`);
  }
  const compiled = compileSafeRegex(pattern);
  if (!compiled.ok) return fail(compiled.error);
  return succeed(
    { ...config, regexRules: [...config.regexRules, pattern] },
    `Added regex rule \`${pattern}\`.`,
  );
}

export function removeRegexRule(
  config: AutomodConfig,
  raw: string,
): ConfigMutation {
  const pattern = raw.trim();
  const next = config.regexRules.filter((entry) => entry !== pattern);
  if (next.length === config.regexRules.length) {
    return fail(`\`${pattern}\` is not a regex rule.`);
  }
  return succeed(
    { ...config, regexRules: next },
    `Removed regex rule \`${pattern}\`.`,
  );
}

export function setRuleToggle(
  config: AutomodConfig,
  id: AutomodRuleId,
  toggle: AutomodRuleToggle,
  value: boolean,
): AutomodConfig {
  const current = ruleSettings(config, id);
  return {
    ...config,
    rules: {
      ...config.rules,
      [id]: { ...current, [toggle]: value },
    },
  };
}

function exemptionList(
  config: AutomodConfig,
  kind: AutomodExemptionKind,
): readonly string[] {
  switch (kind) {
    case "role":
      return config.exemptRoleIds;
    case "channel":
      return config.exemptChannelIds;
    case "member":
      return config.exemptUserIds;
  }
}

function withExemptionList(
  config: AutomodConfig,
  kind: AutomodExemptionKind,
  ids: readonly string[],
): AutomodConfig {
  switch (kind) {
    case "role":
      return { ...config, exemptRoleIds: [...ids] };
    case "channel":
      return { ...config, exemptChannelIds: [...ids] };
    case "member":
      return { ...config, exemptUserIds: [...ids] };
  }
}

export function addExemption(
  config: AutomodConfig,
  kind: AutomodExemptionKind,
  id: string,
): ConfigMutation {
  if (!isSnowflake(id)) return fail("That is not a Discord ID.");
  const current = exemptionList(config, kind);
  if (current.includes(id)) return fail("That entry is already exempt.");
  if (current.length >= AutomodLimits.exemptIds) {
    return fail(`A server can exempt at most ${AutomodLimits.exemptIds} entries.`);
  }
  return succeed(withExemptionList(config, kind, [...current, id]), "Exemption added.");
}

export function removeExemption(
  config: AutomodConfig,
  kind: AutomodExemptionKind,
  id: string,
): ConfigMutation {
  const current = exemptionList(config, kind);
  const next = current.filter((entry) => entry !== id);
  if (next.length === current.length) return fail("That entry is not exempt.");
  return succeed(withExemptionList(config, kind, next), "Exemption removed.");
}
