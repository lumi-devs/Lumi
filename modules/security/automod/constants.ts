export const AutomodModuleName = "automod";

/** Upper bounds for operator-supplied rule data. */
export const AutomodLimits = {
  terms: 100,
  termLength: 100,
  regexRules: 50,
  exemptIds: 50,
} as const;
