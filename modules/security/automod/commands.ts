import type { CommandDefinition, ModuleServices } from "@lumi/module-kit";
import { isSnowflake, withKeyLock } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeErrorCard,
  makeListCard,
  makeSuccessCard,
  makeWarningCard,
  settingsCard,
} from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";
import { replyError } from "../../shared/replies.js";
import {
  securityCounterStoreHealthy,
  securityKey,
} from "../../shared/security.js";
import { getSecurityConfig } from "../../shared/security-config.js";
import { counterStoreLabel } from "../../shared/security-ui.js";
import {
  countLabel,
  durationLabel,
  windowLabel,
} from "../../shared/ui-text.js";
import {
  type AutomodConfig,
  readAutomodConfig,
  saveAutomodConfig,
} from "./config.js";
import { AutomodModuleName } from "./constants.js";
import { countTextMentions, dryRunAutomod } from "./detect.js";
import { isAutomodExempt } from "./exemptions.js";
import { readHeat, resetAutomodHeat } from "./heat.js";
import {
  AutomodExemptionKinds,
  AutomodRuleIds,
  AutomodRules,
  AutomodRuleToggles,
  addExemption,
  addRegexRule,
  addTerm,
  type ConfigMutation,
  isAutomodExemptionKind,
  isAutomodRuleId,
  isAutomodRuleToggle,
  removeExemption,
  removeRegexRule,
  removeTerm,
  ruleDefinition,
  ruleSettings,
  setRuleToggle,
  toggleLabel,
} from "./rules.js";

const RuleChoices = AutomodRuleIds.map((id) => ({
  name: ruleDefinition(id).label,
  value: id,
}));

const RuleToggleChoices = AutomodRuleToggles.map((toggle) => ({
  name: toggle,
  value: toggle,
}));

const ExemptionKindChoices = AutomodExemptionKinds.map((kind) => ({
  name: kind,
  value: kind,
}));

function configLockKey(guildId: string): string {
  return securityKey("automod", "config-lock", guildId);
}

type MutationOutcome =
  | {
      readonly ok: true;
      readonly detail: string;
      readonly config: AutomodConfig;
    }
  | { readonly ok: false; readonly error: string };

async function applyMutation(
  services: ModuleServices,
  guildId: string,
  mutate: (config: AutomodConfig) => ConfigMutation,
): Promise<MutationOutcome> {
  return withKeyLock(
    services,
    configLockKey(guildId),
    async (): Promise<MutationOutcome> => {
      const read = await readAutomodConfig(services, guildId);
      if (!read.ok) {
        return {
          ok: false,
          error: "I could not read this server's automod settings.",
        };
      }
      const mutation = mutate(read.config);
      if (!mutation.ok) return { ok: false, error: mutation.error };
      const saved = await saveAutomodConfig(services, guildId, mutation.config);
      if (!saved.ok) return { ok: false, error: saved.error };
      return { ok: true, detail: mutation.detail, config: saved.config };
    },
    { lockTtlMs: 5_000, deadlineMs: 3_000 },
  ).catch(() => ({
    ok: false as const,
    error: "Automod settings are busy. Try again in a moment.",
  }));
}

function ruleLines(config: AutomodConfig): string[] {
  return AutomodRules.map(
    (rule) =>
      `**${rule.label}** — ${rule.describe(config)} · ${toggleLabel(ruleSettings(config, rule.id))}`,
  );
}

function thresholdLabel(value: number): string {
  return value > 0 ? `${value} heat` : "Off";
}

function enabledRuleCount(config: AutomodConfig): number {
  return AutomodRules.filter((rule) => ruleSettings(config, rule.id).enabled)
    .length;
}

export const automodCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("automod")
    .setDescription("Manage automod rules, exemptions, previews, and heat")
    .addSubcommand((sub) =>
      sub
        .setName("status")
        .setDescription("Show your current heat")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member to inspect")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("rules")
        .setDescription("List every automod rule with its limits and actions"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("toggle")
        .setDescription("Turn one action on or off for a rule")
        .addStringOption((option) =>
          option
            .setName("rule")
            .setDescription("Rule to change")
            .setRequired(true)
            .addChoices(...RuleChoices),
        )
        .addStringOption((option) =>
          option
            .setName("field")
            .setDescription("Action to flip")
            .setRequired(true)
            .addChoices(...RuleToggleChoices),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("term")
        .setDescription("Add or remove a filtered term")
        .addStringOption((option) =>
          option
            .setName("action")
            .setDescription("Add or remove the term")
            .setRequired(true)
            .addChoices(
              { name: "add", value: "add" },
              { name: "remove", value: "remove" },
            ),
        )
        .addStringOption((option) =>
          option
            .setName("term")
            .setDescription("Word or phrase")
            .setRequired(true)
            .setMaxLength(100),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("regex")
        .setDescription("Add or remove a regex rule")
        .addStringOption((option) =>
          option
            .setName("action")
            .setDescription("Add or remove the pattern")
            .setRequired(true)
            .addChoices(
              { name: "add", value: "add" },
              { name: "remove", value: "remove" },
            ),
        )
        .addStringOption((option) =>
          option
            .setName("pattern")
            .setDescription("Regular expression (safe subset)")
            .setRequired(true)
            .setMaxLength(200),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("exempt")
        .setDescription("Exempt a role, channel, or member from automod")
        .addStringOption((option) =>
          option
            .setName("action")
            .setDescription("Add or remove the exemption")
            .setRequired(true)
            .addChoices(
              { name: "add", value: "add" },
              { name: "remove", value: "remove" },
            ),
        )
        .addStringOption((option) =>
          option
            .setName("kind")
            .setDescription("What to exempt")
            .setRequired(true)
            .addChoices(...ExemptionKindChoices),
        )
        .addStringOption((option) =>
          option
            .setName("id")
            .setDescription("Role, channel, or member ID")
            .setRequired(true)
            .setMaxLength(32),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("reset")
        .setDescription("Clear stored heat")
        .addStringOption((option) =>
          option
            .setName("scope")
            .setDescription("Member heat or every tracked member")
            .setRequired(true)
            .addChoices(
              { name: "user", value: "user" },
              { name: "guild", value: "guild" },
            ),
        )
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member to reset (user scope)")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("preview")
        .setDescription("Explain what automod would do with a sample message")
        .addStringOption((option) =>
          option
            .setName("message")
            .setDescription("Sample message text")
            .setRequired(true)
            .setMaxLength(2000),
        )
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member to evaluate heat and exemptions for")
            .setRequired(false),
        )
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Channel to evaluate exemptions for")
            .setRequired(false),
        ),
    ),
  guildOnly: true,
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    const guildId = interaction.guildId;
    const guild = interaction.guild;
    if (!guildId || !guild) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", [
            { label: "Why", value: "Automod runs per server." },
            { label: "Next", value: "Run `/automod status` inside a server." },
          ]),
        ),
      );
      return;
    }

    const read = await readAutomodConfig(services, guildId);
    if (!read.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Automod unavailable", [
            {
              label: "Why",
              value: "I could not read this server's automod settings.",
            },
            { label: "Next", value: "Try again, then check `/lumi`." },
          ]),
        ),
      );
      return;
    }
    const config = read.config;

    switch (interaction.options.getSubcommand()) {
      case "rules": {
        const enabled = services.modules.isEnabled(guildId, AutomodModuleName);
        await interaction.reply(
          ephemeralCard(
            makeListCard("Automod rules", ruleLines(config), {
              subtitle: "Thresholds and actions per rule",
              statusBadge: {
                status: enabled ? "online" : "paused",
                label: enabled ? "Active" : "Off",
              },
              footer: "Use /automod toggle to change an action",
            }),
          ),
        );
        return;
      }
      case "toggle": {
        const ruleId = interaction.options.getString("rule", true);
        const field = interaction.options.getString("field", true);
        if (!isAutomodRuleId(ruleId) || !isAutomodRuleToggle(field)) {
          await replyError(
            interaction,
            "Unknown rule",
            "That rule does not exist.",
          );
          return;
        }
        const result = await applyMutation(services, guildId, (latest) => {
          const value = !ruleSettings(latest, ruleId)[field];
          return {
            ok: true,
            config: setRuleToggle(latest, ruleId, field, value),
            detail: `${ruleDefinition(ruleId).label}: ${field} ${value ? "on" : "off"}.`,
          };
        });
        if (!result.ok) {
          await replyError(interaction, "Not saved", result.error);
          return;
        }
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Rule updated", [
              { label: "Rule", value: ruleDefinition(ruleId).label },
              { label: "Change", value: result.detail },
              {
                label: "Limits",
                value: ruleDefinition(ruleId).describe(result.config),
              },
            ]),
          ),
        );
        return;
      }
      case "term": {
        const action = interaction.options.getString("action", true);
        const term = interaction.options.getString("term", true);
        const result = await applyMutation(services, guildId, (latest) =>
          action === "add" ? addTerm(latest, term) : removeTerm(latest, term),
        );
        if (!result.ok) {
          await replyError(interaction, "Term unchanged", result.error);
          return;
        }
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Filter term", [
              { label: "Result", value: result.detail },
              {
                label: "Terms",
                value: countLabel(result.config.terms.length, "term"),
              },
            ]),
          ),
        );
        return;
      }
      case "regex": {
        const action = interaction.options.getString("action", true);
        const pattern = interaction.options.getString("pattern", true);
        const result = await applyMutation(services, guildId, (latest) =>
          action === "add"
            ? addRegexRule(latest, pattern)
            : removeRegexRule(latest, pattern),
        );
        if (!result.ok) {
          await replyError(interaction, "Regex unchanged", result.error);
          return;
        }
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Regex rule", [
              { label: "Result", value: result.detail },
              {
                label: "Rules",
                value: countLabel(result.config.regexRules.length, "rule"),
              },
            ]),
          ),
        );
        return;
      }
      case "exempt": {
        const action = interaction.options.getString("action", true);
        const kind = interaction.options.getString("kind", true);
        const id = interaction.options.getString("id", true).trim();
        if (!isAutomodExemptionKind(kind)) {
          await replyError(
            interaction,
            "Unknown kind",
            "Pick role, channel, or member.",
          );
          return;
        }
        if (!isSnowflake(id)) {
          await replyError(
            interaction,
            "Invalid ID",
            "That is not a Discord ID.",
          );
          return;
        }
        if (
          kind === "role" &&
          !guild.roles.cache.has(id) &&
          !(await guild.roles.fetch(id).catch(() => null))
        ) {
          await replyError(
            interaction,
            "Role not found",
            "That role is not in this server.",
          );
          return;
        }
        if (
          kind === "channel" &&
          !guild.channels.cache.has(id) &&
          !(await guild.channels.fetch(id).catch(() => null))
        ) {
          await replyError(
            interaction,
            "Channel not found",
            "That channel is not in this server.",
          );
          return;
        }
        const result = await applyMutation(services, guildId, (latest) =>
          action === "add"
            ? addExemption(latest, kind, id)
            : removeExemption(latest, kind, id),
        );
        if (!result.ok) {
          await replyError(interaction, "Exemption unchanged", result.error);
          return;
        }
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Exemption updated", [
              { label: "Result", value: result.detail },
              { label: "Kind", value: kind },
              { label: "ID", value: `\`${id}\`` },
            ]),
          ),
        );
        return;
      }
      case "reset": {
        const scope = interaction.options.getString("scope", true);
        const target = interaction.options.getUser("user");
        if (scope === "user" && !target) {
          await replyError(
            interaction,
            "Pick a member",
            "User scope needs the `user` option, or choose `guild` scope.",
          );
          return;
        }
        const result = await resetAutomodHeat(
          services,
          guildId,
          scope === "user" ? target?.id : undefined,
        );
        await interaction.reply(
          ephemeralCard(
            makeSuccessCard("Heat cleared", [
              { label: "Scope", value: result.scope },
              {
                label: "Cleared",
                value:
                  result.scope === "member"
                    ? `<@${target?.id}>`
                    : countLabel(result.cleared, "member"),
              },
              { label: "Heat", value: "0" },
            ]),
          ),
        );
        return;
      }
      case "preview": {
        const text = interaction.options.getString("message", true);
        const target = interaction.options.getUser("user");
        const channel = interaction.options.getChannel("channel");
        const channelId = channel?.id ?? interaction.channelId;

        if (target) {
          const member = await guild.members.fetch(target.id).catch(() => null);
          if (!member) {
            await interaction.reply(
              ephemeralCard(
                makeWarningCard("Member not found", [
                  {
                    label: "Result",
                    value:
                      "That member is not in this server, so heat and exemptions are unknown.",
                  },
                ]),
              ),
            );
            return;
          }
          const security = await getSecurityConfig(services, guildId);
          if (!security) {
            await replyError(
              interaction,
              "Security settings unavailable",
              "I could not read this server's security settings. Try again.",
            );
            return;
          }
          const exempt = await isAutomodExempt({
            services,
            guild,
            member,
            security,
            config,
            channelId,
          });
          if (exempt) {
            await interaction.reply(
              ephemeralCard(
                makeWarningCard("Would be skipped", [
                  { label: "Member", value: `<@${target.id}>` },
                  {
                    label: "Why",
                    value:
                      "This member is trusted, exempt, or holds the automod bypass permit.",
                  },
                ]),
              ),
            );
            return;
          }
        }

        const memberHeat = target
          ? await readHeat(services, guildId, target.id, config.decayPerMinute)
          : 0;
        const dryRun = dryRunAutomod(
          config,
          {
            content: text,
            mentions: countTextMentions(text),
            attachments: 0,
          },
          memberHeat,
        );
        const matched =
          dryRun.evaluation.matches.length > 0
            ? dryRun.evaluation.matches
                .map((match) => `${match.rule} (${match.detail})`)
                .join(", ")
            : "None";

        await interaction.reply(
          ephemeralCard(
            settingsCard(
              "Automod preview",
              "Dry run: nothing was deleted, timed out, or recorded.",
              [
                {
                  label: "Message",
                  rows: [
                    { label: "Matches", value: matched },
                    { label: "Message heat", value: String(dryRun.heat) },
                    { label: "Stored heat", value: String(memberHeat) },
                    { label: "Total heat", value: String(dryRun.totalHeat) },
                    {
                      label: "Reasons",
                      value: dryRun.evaluation.reasons.join(", ") || "None",
                    },
                  ],
                },
                { label: "Outcome", rows: [...dryRun.plan] },
                {
                  label: "Thresholds",
                  rows: [
                    {
                      label: "Warn",
                      value: thresholdLabel(config.warnThreshold),
                    },
                    {
                      label: "Timeout",
                      value: thresholdLabel(config.timeoutThreshold),
                    },
                    {
                      label: "Quarantine",
                      value: thresholdLabel(config.quarantineThreshold),
                    },
                    {
                      label: "Filter timeout",
                      value:
                        config.filterTimeoutMinutes > 0
                          ? durationLabel(config.filterTimeoutMinutes)
                          : "Off",
                    },
                  ],
                },
              ],
              [],
              {
                thumbnailUrl: guild.iconURL({ size: 256 }) ?? undefined,
              },
            ),
          ),
        );
        return;
      }
      case "status": {
        const target = interaction.options.getUser("user") ?? interaction.user;
        const heat = await readHeat(
          services,
          guildId,
          target.id,
          config.decayPerMinute,
        );
        const enabled = services.modules.isEnabled(guildId, AutomodModuleName);
        const healthy = securityCounterStoreHealthy(services);
        const allowlist = (list: readonly string[]) =>
          list.length > 0
            ? `${countLabel(list.length, "entry", "entries")} allowed`
            : "No exceptions";
        const exemptions = `${countLabel(config.exemptRoleIds.length, "exempt role")} · ${countLabel(config.exemptChannelIds.length, "channel")} · ${countLabel(config.exemptUserIds.length, "member")}`;

        await interaction.reply(
          ephemeralCard(
            settingsCard(
              "Automod",
              `Heat for <@${target.id}> · ${exemptions} exempt · ${enabledRuleCount(config)}/${AutomodRules.length} rules enabled`,
              [
                {
                  label: "Member",
                  rows: [
                    { label: "Heat", value: String(heat) },
                    {
                      label: "Warn at",
                      value: thresholdLabel(config.warnThreshold),
                    },
                    {
                      label: "Timeout at",
                      value: thresholdLabel(config.timeoutThreshold),
                    },
                    {
                      label: "Quarantine at",
                      value: thresholdLabel(config.quarantineThreshold),
                    },
                    {
                      label: "Decays",
                      value: `${config.decayPerMinute} heat per minute`,
                    },
                  ],
                },
                {
                  label: "Filters",
                  rows: [
                    {
                      label: "Mentions",
                      value:
                        config.maxMentions > 0
                          ? `${config.maxMentions} per message`
                          : "Off",
                    },
                    {
                      label: "Invites",
                      value: config.blockInvites
                        ? `Blocked · ${allowlist(config.inviteAllowlist)}`
                        : "Allowed",
                    },
                    {
                      label: "Links",
                      value: config.blockLinks
                        ? `Blocked · ${allowlist(config.linkAllowlist)}`
                        : "Allowed",
                    },
                    {
                      label: "Terms",
                      value: countLabel(config.terms.length, "term"),
                    },
                    {
                      label: "Regex rules",
                      value: countLabel(config.regexRules.length, "rule"),
                    },
                  ],
                },
                {
                  label: "Responses",
                  rows: [
                    {
                      label: "Filter timeout",
                      value:
                        config.filterTimeoutMinutes > 0
                          ? durationLabel(config.filterTimeoutMinutes)
                          : "Off",
                    },
                    {
                      label: "Similarity",
                      value:
                        config.perSimilar > 0
                          ? `${Math.round(config.similarityThreshold * 100)}%`
                          : "Off",
                    },
                    {
                      label: "Panic multiplier",
                      value: config.multiplierEnabled
                        ? `×${config.multiplierBase} while panic mode is active`
                        : "Off",
                    },
                    {
                      label: "Mention lockdown",
                      value:
                        config.lockdownMentionThreshold > 0
                          ? `${config.lockdownMentionThreshold} mentions per ${windowLabel(config.lockdownWindowSeconds)} → ${durationLabel(config.lockdownDurationMinutes)} lockdown`
                          : "Off",
                    },
                    {
                      label: "Counter store",
                      value: counterStoreLabel(healthy),
                    },
                  ],
                },
              ],
              [],
              {
                statusBadge: {
                  status: enabled ? "online" : "paused",
                  label: enabled ? "Active" : "Off",
                },
                thumbnailUrl: guild.iconURL({ size: 256 }) ?? undefined,
                footer: healthy
                  ? undefined
                  : "Mention windows are not counted until the counter store returns.",
              },
            ),
          ),
        );
        return;
      }
    }
  },
};
