import type { CommandDefinition, TaskDefinition } from "@lumi/module-kit";
import { errorMessage, withKeyLock } from "@lumi/module-kit";
import {
  ephemeralCard,
  makeErrorCard,
  makeInfoCard,
  makeListCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { replyError } from "../../../shared/replies.js";
import { botMember } from "../../../shared/roles.js";
import { getModerationConfig, ModerationConfigSchema } from "../config.js";
import {
  ModerationConfigKey,
  RestrictionRoleLimit,
  type RestrictionType,
  RestrictionTypes,
} from "../constants.js";
import {
  getCaseLink,
  getReason,
  resolveActor,
  resolveModerationTarget,
} from "../helpers.js";
import { reasonAutocomplete } from "../reasons.js";
import {
  applyRestriction,
  checkRestrictionRoles,
  closeExpiredRestrictions,
  describeRestrictionProblem,
  listActiveRestrictions,
  RestrictionDefinitions,
  type RestrictionRecord,
  type RestrictionRoleProblem,
  removeRestriction,
  restrictionDefinition,
} from "../restrictions.js";

const TypeChoices = RestrictionDefinitions.map((definition) => ({
  name: definition.label,
  value: definition.type,
}));

function isRestrictionType(value: string): value is RestrictionType {
  return (RestrictionTypes as readonly string[]).includes(value);
}

function expiryTimestamp(record: RestrictionRecord): number {
  return Math.floor(Date.parse(record.expiresAt) / 1000);
}

function caseLabel(record: RestrictionRecord): string {
  if (record.caseNumber !== null) return `#${record.caseNumber}`;
  return record.caseId ? `\`${record.caseId}\`` : "Not recorded";
}

function roleMentions(roleIds: readonly string[]): string {
  return roleIds.length > 0
    ? roleIds.map((roleId) => `<@&${roleId}>`).join(", ")
    : "None";
}

function configLockKey(guildId: string): string {
  return `mod:restriction-config:${guildId}`;
}

type RestrictionConfigOutcome =
  | { readonly ok: true; readonly roleIds: string[] }
  | { readonly ok: false; readonly error: string }
  | { readonly ok: false; readonly problems: readonly RestrictionRoleProblem[] };

async function replyRoleProblems(
  interaction: Parameters<CommandDefinition["execute"]>[0],
  title: string,
  problems: readonly RestrictionRoleProblem[],
): Promise<void> {
  await interaction.reply(
    ephemeralCard(
      makeErrorCard(
        title,
        problems.slice(0, 5).map((problem) => describeRestrictionProblem(problem)),
      ),
    ),
  );
}

export const restrictDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("restrict")
    .setDescription("Apply a restriction role to a member")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Member to restrict")
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("What to restrict")
        .setRequired(true)
        .addChoices(...TypeChoices),
    )
    .addIntegerOption((option) =>
      option
        .setName("duration")
        .setDescription("Minutes until the restriction expires")
        .setMinValue(1)
        .setMaxValue(40320)
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("reason")
        .setDescription("Reason")
        .setMaxLength(512)
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((option) =>
      option
        .setName("message_id")
        .setDescription("Message ID to link to this case")
        .setRequired(false),
    ),
  requiredPermit: "mod.restrict",
  botPermissions: [PermissionFlagsBits.ManageRoles],
  autocomplete: reasonAutocomplete,
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const rawType = interaction.options.getString("type", true);
    const guild = interaction.guild!;

    if (!isRestrictionType(rawType)) {
      await replyError(interaction, "Unknown type", "That restriction does not exist.");
      return;
    }

    try {
      const config = await getModerationConfig(services, guild.id);
      const minutes =
        interaction.options.getInteger("duration") ??
        config.restrictionDefaultMinutes;
      const reason = getReason(interaction);

      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "restrict",
        requireMember: true,
        checkImmune: true,
        botCheck: "manageable",
      });
      if (!resolved.ok || !resolved.member) return;

      const result = await applyRestriction({
        services,
        guild,
        member: resolved.member,
        actor: resolved.actor,
        type: rawType,
        durationMs: minutes * 60_000,
        reason,
        caseLink: getCaseLink(interaction),
      });

      if (!result.ok) {
        switch (result.reason) {
          case "unconfigured":
            await replyError(
              interaction,
              "No restriction role",
              `No role is configured for ${restrictionDefinition(rawType).label.toLowerCase()}. Run \`/restriction-roles type:${rawType} role:<role>\` first.`,
            );
            return;
          case "roles":
            await replyRoleProblems(
              interaction,
              "Restriction role misconfigured",
              result.problems,
            );
            return;
          case "role-change":
            await replyError(
              interaction,
              "Restriction failed",
              "I could not change that member's roles. Check my role hierarchy and the Manage Roles permission.",
            );
            return;
          case "state":
            await replyError(interaction, "Restriction failed", result.error);
            return;
          default:
            await replyError(
              interaction,
              "Restriction failed",
              "This restriction could not be applied.",
            );
            return;
        }
      }

      const definition = restrictionDefinition(rawType);
      await interaction.reply(
        ephemeralCard(
          makeWarningCard(
            result.extended ? "Restriction extended" : "Restriction applied",
            [
              {
                rows: [
                  { label: "Member", value: `<@${target.id}>` },
                  { label: "Type", value: definition.label },
                  { label: "Roles", value: roleMentions(result.record.roleIds) },
                  { label: "Expires", value: `<t:${expiryTimestamp(result.record)}:R>` },
                  { label: "Case", value: caseLabel(result.record) },
                ],
              },
            ],
            {
              subtitle: reason,
              thumbnailUrl: target.displayAvatarURL({ size: 128 }),
              footer: result.caseRecorded
                ? undefined
                : "The role was applied but the case was not recorded",
            },
          ),
        ),
      );
    } catch (error) {
      await replyError(interaction, "Restriction failed", errorMessage(error));
    }
  },
};

export const unrestrictDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("unrestrict")
    .setDescription("Remove a restriction role from a member")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Member to unrestrict")
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("Which restriction to lift")
        .setRequired(true)
        .addChoices(...TypeChoices),
    )
    .addStringOption((option) =>
      option
        .setName("reason")
        .setDescription("Reason")
        .setMaxLength(512)
        .setRequired(false),
    ),
  requiredPermit: "mod.restrict",
  botPermissions: [PermissionFlagsBits.ManageRoles],
  async execute(interaction, services) {
    const target = interaction.options.getUser("user", true);
    const rawType = interaction.options.getString("type", true);
    const guild = interaction.guild!;

    if (!isRestrictionType(rawType)) {
      await replyError(interaction, "Unknown type", "That restriction does not exist.");
      return;
    }

    try {
      const config = await getModerationConfig(services, guild.id);
      const reason = getReason(interaction);
      const resolved = await resolveModerationTarget(interaction, {
        target,
        config,
        action: "unrestrict",
        requireMember: true,
        checkImmune: false,
        botCheck: "manageable",
      });
      if (!resolved.ok || !resolved.member) return;

      const result = await removeRestriction({
        services,
        guild,
        member: resolved.member,
        type: rawType,
        reason,
      });

      if (!result.ok) {
        if (result.reason === "not-restricted") {
          await replyError(
            interaction,
            "No restriction",
            `That member has no active ${restrictionDefinition(rawType).label.toLowerCase()} restriction.`,
          );
          return;
        }
        if (result.reason === "role-change") {
          await replyError(
            interaction,
            "Unrestrict failed",
            "I could not remove that role. Check my role hierarchy and the Manage Roles permission.",
          );
          return;
        }
        await replyError(
          interaction,
          "Unrestrict failed",
          result.reason === "state"
            ? result.error
            : "This restriction could not be removed.",
        );
        return;
      }

      await interaction.reply(
        ephemeralCard(
          makeSuccessCard(
            "Restriction lifted",
            [
              {
                rows: [
                  { label: "Member", value: `<@${target.id}>` },
                  {
                    label: "Type",
                    value: restrictionDefinition(rawType).label,
                  },
                  { label: "Roles removed", value: String(result.rolesRemoved) },
                  {
                    label: "Case",
                    value: result.caseClosed
                      ? "Closed and posted to the modlog"
                      : caseLabel(result.record),
                  },
                ],
              },
            ],
            {
              subtitle: reason,
              thumbnailUrl: target.displayAvatarURL({ size: 128 }),
            },
          ),
        ),
      );
    } catch (error) {
      await replyError(interaction, "Unrestrict failed", errorMessage(error));
    }
  },
};

export const restrictionsDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("restrictions")
    .setDescription("List active restrictions or the configured roles")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addUserOption((option) =>
      option
        .setName("user")
        .setDescription("Member whose restrictions to list")
        .setRequired(false),
    ),
  requiredPermit: "mod.case",
  async execute(interaction, services) {
    const guild = interaction.guild!;
    const target = interaction.options.getUser("user");
    const config = await getModerationConfig(services, guild.id);

    if (!target) {
      await interaction.reply(
        ephemeralCard(
          makeListCard(
            "Restriction roles",
            RestrictionDefinitions.map((definition) => {
              const roleIds = config.restrictionRoles[definition.type];
              return `${definition.label} — ${roleMentions(roleIds)} · blocks ${definition.description} (\`${definition.denies}\`)`;
            }),
            {
              subtitle: "Deny-by-default roles handed out with /restrict",
              footer:
                "Each role must deny the listed capability; I never create roles.",
            },
          ),
        ),
      );
      return;
    }

    const active = await listActiveRestrictions(services, guild.id, target.id);
    if (active.length === 0) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("No active restrictions", [
            { label: "Member", value: `<@${target.id}>` },
            { label: "Result", value: "No restrictions are active." },
          ]),
        ),
      );
      return;
    }

    await interaction.reply(
      ephemeralCard(
        makeListCard(
          "Active restrictions",
          active.map((record) => {
            const definition = restrictionDefinition(record.type);
            const missing = record.roleIds.filter(
              (roleId) => !guild.roles.cache.has(roleId),
            );
            const deleted =
              missing.length > 0
                ? ` · ${missing.length} deleted role(s)`
                : "";
            return `${definition.label} — expires <t:${expiryTimestamp(record)}:R> · case ${caseLabel(record)} · ${roleMentions(record.roleIds)}${deleted}`;
          }),
          {
            subtitle: `<@${target.id}> · ${active.length} active`,
            thumbnailUrl: target.displayAvatarURL({ size: 128 }),
          },
        ),
      ),
    );
  },
};

export const restrictionRolesDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("restriction-roles")
    .setDescription("Configure which role backs each restriction type")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("Restriction to configure")
        .setRequired(false)
        .addChoices(...TypeChoices),
    )
    .addRoleOption((option) =>
      option
        .setName("role")
        .setDescription("Role to add for this restriction")
        .setRequired(false),
    )
    .addBooleanOption((option) =>
      option
        .setName("clear")
        .setDescription("Remove every role from this restriction type")
        .setRequired(false),
    ),
  requiredPermit: "admin.config",
  botPermissions: [PermissionFlagsBits.ManageRoles],
  async execute(interaction, services) {
    const guild = interaction.guild!;
    const actor = await resolveActor(interaction);
    const rawType = interaction.options.getString("type");
    const requestedRole = interaction.options.getRole("role");
    const clear = interaction.options.getBoolean("clear") ?? false;

    if (!rawType) {
      const config = await getModerationConfig(services, guild.id);
      await interaction.reply(
        ephemeralCard(
          makeListCard(
            "Restriction roles",
            RestrictionDefinitions.map((definition) => {
              const roleIds = config.restrictionRoles[definition.type];
              return `${definition.label} — ${roleMentions(roleIds)} · denies ${definition.denies}`;
            }),
            {
              subtitle: "Pick a type and role to add, or clear a type",
              footer: "I never create or edit roles; configure the deny in Discord.",
            },
          ),
        ),
      );
      return;
    }

    if (!isRestrictionType(rawType)) {
      await replyError(
        interaction,
        "Unknown type",
        "That restriction does not exist.",
      );
      return;
    }

    const outcome = await withKeyLock<RestrictionConfigOutcome>(
      services,
      configLockKey(guild.id),
      async (): Promise<RestrictionConfigOutcome> => {
        const stored = await services.moduleConfig.read(
          guild.id,
          ModerationConfigKey,
        );
        const raw = (stored ?? {}) as Record<string, unknown>;
        const parsed = ModerationConfigSchema.safeParse(raw);
        if (!parsed.success) {
          return {
            ok: false as const,
            error:
              "The stored moderation settings are invalid. Fix them in `/lumi` first.",
          };
        }

        const config = await getModerationConfig(services, guild.id);
        const current = config.restrictionRoles[rawType];
        let next: string[];

        if (clear) {
          next = [];
        } else {
          if (!requestedRole) {
            return {
              ok: false as const,
              error: "Pick a role to add, or set `clear` to remove every role.",
            };
          }
          const role =
            guild.roles.cache.get(requestedRole.id) ??
            (await guild.roles.fetch(requestedRole.id).catch(() => null));
          if (!role) {
            return {
              ok: false as const,
              error: "That role is not in this server.",
            };
          }
          if (current.includes(role.id)) {
            return {
              ok: false as const,
              error: "That role is already configured for this restriction.",
            };
          }
          if (current.length >= RestrictionRoleLimit) {
            return {
              ok: false as const,
              error: `A restriction can use at most ${RestrictionRoleLimit} roles.`,
            };
          }

          const check = checkRestrictionRoles({
            guildId: guild.id,
            roleIds: [role.id],
            roles: [role],
            missingRoleIds: [],
            botTopPosition:
              (await botMember(guild))?.roles.highest.position ?? 0,
            actorTopPosition:
              actor && actor.id === guild.ownerId
                ? Number.POSITIVE_INFINITY
                : (actor?.roles.highest.position ?? 0),
          });
          if (!check.ok) {
            return { ok: false as const, problems: check.problems };
          }
          next = [...current, role.id];
        }

        const nextConfig = {
          ...parsed.data,
          restrictionRoles: {
            ...config.restrictionRoles,
            [rawType]: next,
          },
        };
        try {
          await services.moduleConfig.save(
            guild.id,
            ModerationConfigKey,
            nextConfig,
          );
        } catch (error) {
          services.observability?.logger?.warn?.(
            "[mod] restriction roles save failed",
            { guildId: guild.id, error: errorMessage(error) },
          );
          return {
            ok: false as const,
            error: "I could not save the restriction roles.",
          };
        }
        return { ok: true as const, roleIds: next };
      },
      { lockTtlMs: 5_000, deadlineMs: 3_000 },
    ).catch(() => ({
      ok: false as const,
      error: "Restriction settings are busy. Try again in a moment.",
    }));

    if (!outcome.ok) {
      if ("problems" in outcome) {
        await replyRoleProblems(
          interaction,
          "Restriction role misconfigured",
          outcome.problems,
        );
        return;
      }
      await replyError(interaction, "Not saved", outcome.error);
      return;
    }

    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Restriction roles updated", [
          { label: "Type", value: restrictionDefinition(rawType).label },
          { label: "Roles", value: roleMentions(outcome.roleIds) },
          { label: "Denies", value: restrictionDefinition(rawType).denies },
        ]),
      ),
    );
  },
};

export const restrictionExpiryTask: TaskDefinition = {
  name: "restriction-expiry",
  cron: "*/5 * * * *",
  async handler(services) {
    try {
      const closed = await closeExpiredRestrictions(services);
      if (closed > 0) {
        services.observability.logger.info("[mod] restrictions expired", {
          closed,
        });
      }
    } catch (error) {
      services.observability.logger.warn(
        "[mod] restriction expiry sweep failed",
        { error },
      );
    }
  },
};
