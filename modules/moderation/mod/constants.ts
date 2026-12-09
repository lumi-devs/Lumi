export const ModerationConfigKey = "mod";

export const ModerationModuleName = "mod";

/** Restriction kinds a server can hand out as roles. */
export const RestrictionTypes = [
  "attachments",
  "embeds",
  "emoji",
  "voice",
  "threads",
] as const;

export type RestrictionType = (typeof RestrictionTypes)[number];

/** A restriction type can map to a small set of roles. */
export const RestrictionRoleLimit = 5;

/** Durable per-member restriction state, stored under the guild scope. */
export const RestrictionStateKey = "restrictions";

export const RestrictionExpirySweepLimit = 200;

