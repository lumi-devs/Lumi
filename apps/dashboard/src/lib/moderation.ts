/** Client-safe moderation labels shared by pages and server helpers. */

export const CaseTypeChoices = [
  "ban",
  "unban",
  "kick",
  "timeout",
  "warn",
  "note",
  "softban",
  "quarantine",
  "unquarantine",
  "voice_mute",
  "unvoice_mute",
  "restrict_attachments",
  "restrict_embeds",
  "restrict_emoji",
  "restrict_voice",
  "restrict_threads",
] as const;

export const AppealDecisions = ["uphold", "reduce", "revoke"] as const;

export const AppealDecisionOptions = [
  { value: "uphold", label: "Uphold" },
  { value: "reduce", label: "Reduce" },
  { value: "revoke", label: "Revoke" },
] as const;
