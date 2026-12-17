import {
  type ComponentHandlerDefinition,
  errorMessage,
  isDiscordErrorCode,
  type ModuleServices,
  withKeyLock,
} from "@lumi/module-kit";
import {
  row as actionRow,
  type CardReply,
  cardCreateOptions,
  cardMessage,
  createActionButton,
  makeCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelType,
  type Guild,
  type GuildMember,
  MessageFlags,
  type ModalActionRowComponentBuilder,
  ModalBuilder,
  type TextChannel,
  TextInputBuilder,
  TextInputStyle,
  type ThreadChannel,
  type User,
} from "discord.js";
import { replyError, replySuccess } from "../../shared/replies.js";
import { quarantineCacheKey } from "../../shared/security.js";
import {
  caseTypeLabel,
  isCaseArchived,
  type JsonObject,
  jsonObject,
  type ModerationCaseRow,
  normalizedCaseType,
  sendModlogCard,
} from "./cases.js";
import { getModerationConfig } from "./config.js";
import { recordCase, restoreRolesAfterQuarantine } from "./helpers.js";
import { ModIds } from "./ids.js";

export const AppealKeyPrefix = "appeal:";
const AppealCooldownKeyPrefix = "appeal-cooldown:";
const AppealReasonLimit = 1_000;
const AppealDecisionReasonLimit = 512;
const AppealOpenLockTtlMs = 15_000;
const AppealDecisionLockTtlMs = 15_000;

const AppealableCaseTypes = new Set([
  "BAN",
  "KICK",
  "TIMEOUT",
  "QUARANTINE",
  "VOICE_MUTE",
  "SOFTBAN",
]);

export type AppealStatus = "open" | "upheld" | "reduced" | "revoked";
export type AppealDecision = "uphold" | "reduce" | "revoke";

export interface AppealRecord {
  caseId: string;
  caseNumber: number;
  userId: string;
  threadId: string;
  reason: string;
  status: AppealStatus;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  decisionReason?: string;
}

interface AppealCooldown {
  startedAt: string;
  endsAt: string;
}

export type AppealEligibility =
  | { ok: true; row: ModerationCaseRow }
  | { ok: false; title: string; message: string };

export type OpenAppealResult =
  | { ok: true; record: AppealRecord; threadId: string }
  | { ok: false; title: string; message: string };

export type DecideAppealResult =
  | {
      ok: true;
      record: AppealRecord;
      detail: string;
      alreadyDecided: boolean;
    }
  | { ok: false; title: string; message: string };

export interface OpenAppealInput {
  services: ModuleServices;
  guild: Guild;
  user: User;
  caseNumber: number;
  reason: string;
}

export interface DecideAppealInput {
  services: ModuleServices;
  guild: Guild;
  caseNumber: number;
  decision: AppealDecision;
  moderator: GuildMember;
  reason: string;
}

const DecisionStatus: Record<AppealDecision, AppealStatus> = {
  uphold: "upheld",
  reduce: "reduced",
  revoke: "revoked",
};

export function parseAppealDecision(
  value: string | undefined,
): AppealDecision | null {
  return value === "uphold" || value === "reduce" || value === "revoke"
    ? value
    : null;
}

function appealKey(caseId: string): string {
  return `${AppealKeyPrefix}${caseId}`;
}

function cooldownKey(userId: string): string {
  return `${AppealCooldownKeyPrefix}${userId}`;
}

export async function readAppeal(
  services: ModuleServices,
  guildId: string,
  caseId: string,
): Promise<AppealRecord | null> {
  return services.data
    .guild(guildId)
    .get<AppealRecord>(appealKey(caseId))
    .catch(() => null);
}

async function writeAppeal(
  services: ModuleServices,
  guildId: string,
  record: AppealRecord,
): Promise<void> {
  await services.data
    .guild(guildId)
    .set(appealKey(record.caseId), record);
}

/** Remaining cooldown in milliseconds, or 0 when an appeal may be opened. */
export async function appealCooldownRemaining(
  services: ModuleServices,
  guildId: string,
  userId: string,
  cooldownHours: number,
  now: number = Date.now(),
): Promise<number> {
  if (cooldownHours <= 0) return 0;
  const stored = await services.data
    .guild(guildId)
    .get<AppealCooldown>(cooldownKey(userId))
    .catch(() => null);
  if (!stored) return 0;
  const endsAt = Date.parse(stored.endsAt);
  return Number.isFinite(endsAt) && endsAt > now ? endsAt - now : 0;
}

async function startAppealCooldown(
  services: ModuleServices,
  guildId: string,
  userId: string,
  cooldownHours: number,
  now: Date = new Date(),
): Promise<void> {
  if (cooldownHours <= 0) return;
  const endsAt = new Date(now.getTime() + cooldownHours * 3_600_000);
  const value: AppealCooldown = {
    startedAt: now.toISOString(),
    endsAt: endsAt.toISOString(),
  };
  await services.data.guild(guildId).set(cooldownKey(userId), value, {
    ttlMs: cooldownHours * 3_600_000 + 60_000,
  });
}

/**
 * Removes appeal state belonging to a user during a data-deletion request.
 * Returns the number of appeal records removed.
 */
export async function deleteAppealData(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<number> {
  const store = services.data.guild(guildId);
  let removed = 0;
  let after: string | undefined;
  for (;;) {
    const page = await store.list<{ userId?: string }>({
      prefix: AppealKeyPrefix,
      limit: 100,
      ...(after !== undefined ? { after } : {}),
    });
    for (const row of page.rows) {
      if (row.value?.userId !== userId) continue;
      if (await store.delete(row.key)) removed++;
    }
    if (!page.hasMore) break;
    after = page.rows.at(-1)?.id;
    if (after === undefined) break;
  }
  await store.delete(cooldownKey(userId)).catch(() => undefined);
  return removed;
}

export async function listAppealableCases(
  services: ModuleServices,
  guildId: string,
  userId: string,
): Promise<ModerationCaseRow[]> {
  const rows = await services.db.moderation.listForTarget(
    guildId,
    userId,
    0,
    50,
  );
  return rows.filter(
    (row) =>
      row.targetId === userId &&
      row.active !== false &&
      !isCaseArchived(row) &&
      AppealableCaseTypes.has(normalizedCaseType(row.type)),
  );
}

export async function resolveAppealCase(
  services: ModuleServices,
  guildId: string,
  userId: string,
  caseNumber: number,
): Promise<AppealEligibility> {
  const row = await services.db.moderation.findByNumber(guildId, caseNumber);
  if (!row) {
    return {
      ok: false,
      title: "Case not found",
      message: `Case #${caseNumber} does not exist.`,
    };
  }
  if (row.targetId !== userId) {
    return {
      ok: false,
      title: "Not your case",
      message: "You can only appeal moderation cases against yourself.",
    };
  }
  if (row.active === false) {
    return {
      ok: false,
      title: "Case closed",
      message: `Case #${caseNumber} is already closed.`,
    };
  }
  if (isCaseArchived(row)) {
    return {
      ok: false,
      title: "Case archived",
      message: `Case #${caseNumber} has been archived and cannot be appealed.`,
    };
  }
  if (!AppealableCaseTypes.has(normalizedCaseType(row.type))) {
    return {
      ok: false,
      title: "Not appealable",
      message: `Case #${caseNumber} is not a punishment you can appeal.`,
    };
  }

  const existing = await readAppeal(services, guildId, row.id);
  if (existing?.status === "open") {
    return {
      ok: false,
      title: "Appeal already open",
      message: `You already have an open appeal for case #${caseNumber}.`,
    };
  }
  if (existing) {
    return {
      ok: false,
      title: "Appeal already decided",
      message: `The appeal for case #${caseNumber} was already decided.`,
    };
  }

  return { ok: true, row };
}

function isAppealParent(channel: unknown): channel is TextChannel {
  if (!channel || typeof channel !== "object") return false;
  const candidate = channel as {
    type?: ChannelType;
    isTextBased?: () => boolean;
    isThread?: () => boolean;
    threads?: unknown;
  };
  return Boolean(
    candidate.type === ChannelType.GuildText &&
    typeof candidate.isTextBased === "function" &&
    candidate.isTextBased() &&
    typeof candidate.isThread === "function" &&
    !candidate.isThread() &&
    candidate.threads &&
    typeof candidate.threads === "object",
  );
}

function appealThreadName(caseNumber: number, user: User): string {
  return `appeal-${caseNumber}-${user.username}`.slice(0, 100);
}

function appealSummaryCard(
  modCase: ModerationCaseRow,
  user: User,
  reason: string,
  moderatorTag: string | null,
): CardReply {
  const createdAt = Math.floor(new Date(modCase.createdAt).getTime() / 1000);
  return makeCard(
    "info",
    `Appeal · Case #${modCase.caseNumber}`,
    [
      {
        rows: [
          { label: "Target", value: `${user.tag} (${user.id})` },
          { label: "Case type", value: caseTypeLabel(modCase.type) },
          {
            label: "Moderator",
            value: moderatorTag ? `${moderatorTag}` : modCase.moderatorId,
          },
          {
            label: "Case reason",
            value: modCase.reason ?? "No reason recorded",
          },
          { label: "Appeal reason", value: reason },
          { label: "Opened", value: `<t:${createdAt}:F>` },
        ],
      },
    ],
    {
      subtitle: "Staff decision required",
      actionRows: [
        actionRow(
          createActionButton({
            customId: ModIds.appealDecide(modCase.caseNumber, "uphold"),
            label: "Uphold",
            style: ButtonStyle.Secondary,
          }),
          createActionButton({
            customId: ModIds.appealDecide(modCase.caseNumber, "reduce"),
            label: "Reduce",
            style: ButtonStyle.Primary,
          }),
          createActionButton({
            customId: ModIds.appealDecide(modCase.caseNumber, "revoke"),
            label: "Revoke",
            style: ButtonStyle.Danger,
          }),
        ),
      ],
      separatorAboveActionRows: true,
      footer: "Only staff with the mod.case permit can decide this appeal",
    },
  );
}

export function appealOutcomeCard(
  record: AppealRecord,
  decision: AppealDecision,
  moderatorTag: string,
  detail: string,
): CardReply {
  const status = DecisionStatus[decision];
  const rows = [
    { label: "Case", value: `#${record.caseNumber}` },
    { label: "Decision", value: status.toUpperCase() },
    { label: "Decided by", value: moderatorTag },
    { label: "Reason", value: record.decisionReason ?? "No reason provided" },
    { label: "Reversal", value: detail },
  ];
  return decision === "uphold"
    ? makeWarningCard("Appeal upheld", [{ rows }])
    : makeSuccessCard(`Appeal ${status}`, [{ rows }]);
}

export async function openAppeal(
  input: OpenAppealInput,
): Promise<OpenAppealResult> {
  const { services, guild, user, caseNumber } = input;
  const config = await getModerationConfig(services, guild.id);
  if (!config.appealsEnabled) {
    return {
      ok: false,
      title: "Appeals disabled",
      message: "Appeals are disabled on this server.",
    };
  }
  if (!config.appealChannelId) {
    return {
      ok: false,
      title: "Appeals not configured",
      message:
        "No appeals channel is set. Ask an administrator to configure one in the moderation module settings.",
    };
  }

  const remaining = await appealCooldownRemaining(
    services,
    guild.id,
    user.id,
    config.appealCooldownHours,
  );
  if (remaining > 0) {
    const until = Math.floor((Date.now() + remaining) / 1000);
    return {
      ok: false,
      title: "Cooldown",
      message: `You can open another appeal <t:${until}:R>.`,
    };
  }

  const reason = input.reason.trim().slice(0, AppealReasonLimit);
  if (!reason) {
    return {
      ok: false,
      title: "Reason required",
      message: "Describe why this punishment should be reviewed.",
    };
  }

  let acquired = false;
  const result = await withKeyLock(
    services,
    `lumi:mod:appeal:open:${guild.id}:${user.id}`,
    async (): Promise<OpenAppealResult> => {
      acquired = true;
      const currentCooldown = await appealCooldownRemaining(
        services,
        guild.id,
        user.id,
        config.appealCooldownHours,
      );
      if (currentCooldown > 0) {
        const until = Math.floor((Date.now() + currentCooldown) / 1000);
        return {
          ok: false,
          title: "Cooldown",
          message: `You can open another appeal <t:${until}:R>.`,
        };
      }
      const eligibility = await resolveAppealCase(
        services,
        guild.id,
        user.id,
        caseNumber,
      );
      if (!eligibility.ok) return eligibility;
      const row = eligibility.row;

      const channel = await guild.channels
        .fetch(config.appealChannelId!)
        .catch(() => null);
      if (!isAppealParent(channel)) {
        return {
          ok: false,
          title: "Appeals channel unavailable",
          message:
            "The appeals channel is missing or is not a text channel. Ask an administrator to fix it.",
        };
      }

      let thread: ThreadChannel;
      try {
        thread = await channel.threads.create({
          name: appealThreadName(caseNumber, user),
          type: ChannelType.PrivateThread,
          invitable: false,
          reason: `Appeal opened by ${user.tag}`,
        });
      } catch (error) {
        services.observability.logger.warn("[mod] appeal thread creation failed", {
          guildId: guild.id,
          caseId: row.id,
          error,
        });
        return {
          ok: false,
          title: "Appeal failed",
          message:
            "I could not create the private appeal thread. Check my Create Private Threads permission.",
        };
      }

      const record: AppealRecord = {
        caseId: row.id,
        caseNumber: row.caseNumber ?? caseNumber,
        userId: user.id,
        threadId: thread.id,
        reason,
        status: "open",
        createdAt: new Date().toISOString(),
      };

      try {
        await writeAppeal(services, guild.id, record);
      } catch (error) {
        await thread.delete("Appeal could not be saved").catch(() => undefined);
        services.observability.logger.error("[mod] appeal record write failed", {
          guildId: guild.id,
          caseId: row.id,
          error,
        });
        return {
          ok: false,
          title: "Appeal failed",
          message: "I could not save the appeal. Try again in a moment.",
        };
      }

      await thread.members.add(user.id).catch(() => undefined);
      const moderator = await services.client.users
        .fetch(row.moderatorId)
        .catch(() => null);
      await thread
        .send(
          cardCreateOptions(
            appealSummaryCard(row, user, reason, moderator?.tag ?? null),
          ),
        )
        .catch(() => undefined);
      await startAppealCooldown(
        services,
        guild.id,
        user.id,
        config.appealCooldownHours,
      );

      return { ok: true, record, threadId: thread.id };
    },
    { lockTtlMs: AppealOpenLockTtlMs, deadlineMs: 5_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return null;
  });

  if (!result) {
    return {
      ok: false,
      title: "Appeal busy",
      message: "Another appeal is being opened for you. Try again in a moment.",
    };
  }
  return result;
}

function appealMetadata(
  metadata: unknown,
  record: AppealRecord,
): JsonObject {
  const next = jsonObject(metadata);
  next.appeal = {
    status: record.status,
    decidedBy: record.decidedBy ?? null,
    decidedAt: record.decidedAt ?? null,
    reason: record.decisionReason ?? null,
  };
  return next;
}

interface ReversalInput {
  services: ModuleServices;
  guild: Guild;
  row: ModerationCaseRow;
  moderator: GuildMember;
  reason: string;
}

async function reversePunishment(input: ReversalInput): Promise<string> {
  const { services, guild, row, moderator, reason } = input;
  const targetId = row.targetId;
  const member = await guild.members.fetch(targetId).catch(() => null);

  switch (normalizedCaseType(row.type)) {
    case "BAN": {
      try {
        await guild.bans.remove(targetId, reason);
        return "Ban removed.";
      } catch (error) {
        if (isDiscordErrorCode(error, 10026)) return "User was not banned.";
        services.observability.logger.warn("[mod] appeal ban reversal failed", {
          guildId: guild.id,
          targetId,
          error,
        });
        return `Could not remove the ban: ${errorMessage(error)}`;
      }
    }
    case "TIMEOUT": {
      if (!member) return "Member is no longer in the server.";
      if (!member.isCommunicationDisabled()) return "Timeout already expired.";
      try {
        await member.timeout(null, reason);
        return "Timeout removed.";
      } catch (error) {
        return `Could not remove the timeout: ${errorMessage(error)}`;
      }
    }
    case "QUARANTINE": {
      if (!member) return "Member is no longer in the server.";
      const oldRoles = jsonObject(row.metadata).oldRoles;
      const roleIds = Array.isArray(oldRoles)
        ? oldRoles.filter((id): id is string => typeof id === "string")
        : [];
      const actorPosition =
        moderator.id === guild.ownerId
          ? Number.POSITIVE_INFINITY
          : moderator.roles.highest.position;
      try {
        const restored = await restoreRolesAfterQuarantine({
          guild,
          member,
          oldRoleIds: roleIds,
          actorPosition,
          reason,
        });
        await services.db.cache
          .del(quarantineCacheKey(guild.id, member.id))
          .catch(() => undefined);
        return `Quarantine lifted, ${restored.length} role(s) restored.`;
      } catch (error) {
        return `Could not restore roles: ${errorMessage(error)}`;
      }
    }
    case "VOICE_MUTE": {
      if (!member) return "Member is no longer in the server.";
      try {
        await member.voice.setMute(false, reason);
        return "Voice mute removed.";
      } catch (error) {
        return `Could not remove the voice mute: ${errorMessage(error)}`;
      }
    }
    case "KICK":
      return "Kicks cannot be reversed; the member may rejoin.";
    case "SOFTBAN":
      return "Softbans already lift the ban automatically.";
    default:
      return "No reversible punishment is attached to this case.";
  }
}

async function postAppealOutcome(
  services: ModuleServices,
  record: AppealRecord,
  card: CardReply,
): Promise<void> {
  const channel = await services.client.channels
    .fetch(record.threadId)
    .catch(() => null);
  if (!channel?.isTextBased() || !("send" in channel)) return;
  await channel.send(cardCreateOptions(card)).catch(() => undefined);
  if (channel.isThread()) {
    await channel.setLocked(true).catch(() => undefined);
    await channel.setArchived(true).catch(() => undefined);
  }
}

export async function decideAppeal(
  input: DecideAppealInput,
): Promise<DecideAppealResult> {
  const { services, guild, caseNumber, decision, moderator } = input;
  const modCase = await services.db.moderation.findByNumber(
    guild.id,
    caseNumber,
  );
  if (!modCase) {
    return {
      ok: false,
      title: "Case not found",
      message: `Case #${caseNumber} does not exist.`,
    };
  }
  const existing = await readAppeal(services, guild.id, modCase.id);
  if (!existing) {
    return {
      ok: false,
      title: "No appeal",
      message: `Case #${caseNumber} has no appeal to decide.`,
    };
  }

  const reason =
    input.reason.trim().slice(0, AppealDecisionReasonLimit) ||
    "No reason provided";

  let acquired = false;
  const result = await withKeyLock(
    services,
    `lumi:mod:appeal:decide:${guild.id}:${caseNumber}`,
    async (): Promise<DecideAppealResult> => {
      acquired = true;
      const record = await readAppeal(services, guild.id, modCase.id);
      if (!record) {
        return {
          ok: false,
          title: "No appeal",
          message: `Case #${caseNumber} has no appeal to decide.`,
        };
      }
      if (record.status !== "open") {
        return {
          ok: true,
          record,
          detail: "This appeal was already decided.",
          alreadyDecided: true,
        };
      }

      const detail =
        decision === "uphold"
          ? "Punishment unchanged."
          : await reversePunishment({
              services,
              guild,
              row: modCase,
              moderator,
              reason,
            });

      if (decision === "reduce") {
        const reduced = await recordCase(services, {
          guildId: guild.id,
          action: "warn",
          targetId: modCase.targetId,
          moderatorId: moderator.id,
          reason: `Appeal reduced case #${caseNumber}: ${reason}`,
        });
        if (!reduced.ok) {
          services.observability.logger.warn(
            "[mod] reduced appeal warn case failed",
            { guildId: guild.id, caseId: modCase.id, error: reduced.error },
          );
        }
      }

      const decided: AppealRecord = {
        ...record,
        status: DecisionStatus[decision],
        decidedAt: new Date().toISOString(),
        decidedBy: moderator.id,
        decisionReason: reason,
      };

      await services.db.moderation
        .amend(guild.id, caseNumber, {
          metadata: appealMetadata(modCase.metadata, decided),
        })
        .catch((error) => {
          services.observability.logger.warn(
            "[mod] appeal metadata update failed",
            { guildId: guild.id, caseId: modCase.id, error },
          );
          return null;
        });

      const closed =
        decision === "uphold"
          ? null
          : await services.modlog
              ?.closeCase({
                guildId: guild.id,
                caseId: modCase.id,
                reason: `Appeal ${decision} by ${moderator.user.tag}: ${reason}`,
              })
              .catch(() => null);

      await writeAppeal(services, guild.id, decided).catch(() => undefined);

      const card = appealOutcomeCard(
        decided,
        decision,
        moderator.user.tag,
        detail,
      );
      if (decision === "uphold" || !closed) {
        await sendModlogCard(services, guild.id, card);
      }
      await postAppealOutcome(services, decided, card);

      return { ok: true, record: decided, detail, alreadyDecided: false };
    },
    { lockTtlMs: AppealDecisionLockTtlMs, deadlineMs: 5_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return null;
  });

  if (!result) {
    return {
      ok: false,
      title: "Appeal busy",
      message: "This appeal is already being decided. Try again in a moment.",
    };
  }
  return result;
}

export async function showAppealModal(
  interaction: { showModal: (modal: ModalBuilder) => Promise<unknown> },
  caseNumber: number,
): Promise<void> {
  const modal = new ModalBuilder()
    .setCustomId(ModIds.appealReason(caseNumber))
    .setTitle(`Appeal case #${caseNumber}`.slice(0, 45))
    .addComponents(
      new ActionRowBuilder<ModalActionRowComponentBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("reason")
          .setLabel("Why should this punishment be reviewed?")
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(AppealReasonLimit)
          .setRequired(true),
      ),
    );
  await interaction.showModal(modal);
}

export const appealOpenComponent: ComponentHandlerDefinition = {
  customIdPrefix: ModIds.appealOpen,
  guildOnly: true,
  async handler(interaction, services) {
    if (!interaction.isStringSelectMenu()) return;
    if (!interaction.guildId) {
      await replyError(interaction, "Server only", "Appeals run in servers.");
      return;
    }
    const caseNumber = Number.parseInt(interaction.values[0] ?? "", 10);
    if (!Number.isInteger(caseNumber) || caseNumber < 1) {
      await replyError(interaction, "Invalid case", "Choose a case to appeal.");
      return;
    }

    const eligibility = await resolveAppealCase(
      services,
      interaction.guildId,
      interaction.user.id,
      caseNumber,
    );
    if (!eligibility.ok) {
      await replyError(interaction, eligibility.title, eligibility.message);
      return;
    }
    await showAppealModal(interaction, caseNumber);
  },
};

export const appealReasonComponent: ComponentHandlerDefinition = {
  customIdPrefix: ModIds.appealReasonPrefix,
  guildOnly: true,
  async handler(interaction, services) {
    if (!interaction.isModalSubmit()) return;
    const guild = interaction.guild;
    if (!guild) {
      await replyError(interaction, "Server only", "Appeals run in servers.");
      return;
    }
    const caseNumber = Number.parseInt(
      interaction.customId.split(":")[3] ?? "",
      10,
    );
    if (!Number.isInteger(caseNumber) || caseNumber < 1) {
      await replyError(interaction, "Invalid case", "This appeal is malformed.");
      return;
    }

    const reason = interaction.fields.getTextInputValue("reason");
    await interaction
      .deferReply({ flags: MessageFlags.Ephemeral })
      .catch(() => undefined);

    try {
      const result = await openAppeal({
        services,
        guild,
        user: interaction.user,
        caseNumber,
        reason,
      });
      if (!result.ok) {
        await replyError(interaction, result.title, result.message);
        return;
      }
      await replySuccess(
        interaction,
        "Appeal opened",
        `Your appeal for case #${result.record.caseNumber} is open in <#${result.threadId}>.`,
      );
    } catch (error) {
      await replyError(interaction, "Appeal failed", errorMessage(error));
    }
  },
};

export const appealDecisionComponent: ComponentHandlerDefinition = {
  customIdPrefix: ModIds.appealDecidePrefix,
  guildOnly: true,
  requiredPermit: "mod.case",
  async handler(interaction, services) {
    if (!interaction.isButton()) return;
    const guild = interaction.guild;
    if (!guild) {
      await replyError(interaction, "Server only", "Appeals run in servers.");
      return;
    }
    const [, , , rawCaseNumber, rawDecision] = interaction.customId.split(":");
    const caseNumber = Number.parseInt(rawCaseNumber ?? "", 10);
    const decision = parseAppealDecision(rawDecision);
    if (!Number.isInteger(caseNumber) || !decision) {
      await replyError(
        interaction,
        "Invalid appeal",
        "This appeal button is malformed.",
      );
      return;
    }

    const moderator = await guild.members
      .fetch(interaction.user.id)
      .catch(() => null);
    if (!moderator) {
      await replyError(
        interaction,
        "Cannot verify roles",
        "I could not verify your server roles. Try again.",
      );
      return;
    }

    await interaction
      .deferReply({ flags: MessageFlags.Ephemeral })
      .catch(() => undefined);

    try {
      const result = await decideAppeal({
        services,
        guild,
        caseNumber,
        decision,
        moderator,
        reason: "",
      });
      if (!result.ok) {
        await replyError(interaction, result.title, result.message);
        return;
      }
      const card = makeSuccessCard(
        result.alreadyDecided ? "Appeal already decided" : "Appeal decided",
        [
          {
            rows: [
              { label: "Case", value: `#${result.record.caseNumber}` },
              { label: "Decision", value: result.record.status.toUpperCase() },
              { label: "Detail", value: result.detail },
            ],
          },
        ],
      );
      await interaction.editReply(cardMessage(card));
      if (interaction.message) {
        await interaction.message
          .edit(
            cardMessage(
              appealOutcomeCard(
                result.record,
                decision,
                interaction.user.tag,
                result.detail,
              ),
            ),
          )
          .catch(() => undefined);
      }
    } catch (error) {
      await replyError(interaction, "Appeal decision failed", errorMessage(error));
    }
  },
};
