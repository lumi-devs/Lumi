import type { ModuleServices } from "@lumi/module-kit";
import { isSnowflake, requireGuildId } from "@lumi/module-kit";
import {
  type GuildMember,
  type Interaction,
  type MessageComponentInteraction,
  PermissionFlagsBits,
} from "discord.js";
import { replyError, replySuccess } from "../../shared/replies.js";
import { isModuleEnabled } from "./config.js";
import { handleAdminInteraction } from "./generator-panel.js";
import { stripPrefix, TempVcIds, TempVcPrefixes } from "./ids.js";
import { showTextModal } from "./modals.js";
import {
  buildControlPanel,
  controlState,
  deleteTempVoiceChannel,
  findTempChannel,
  type ManagedChannel,
  type OwnershipTransferOutcome,
  resolveGuildVoiceChannel,
  transferOwnership,
} from "./panel.js";
import { showCard } from "./reply.js";
import type { TempVcInteraction } from "./types.js";
import {
  bitrateCard,
  bitrateLabel,
  deleteConfirmCard,
  memberActionCard,
} from "./ui.js";

const TrustPermissions = {
  ViewChannel: true,
  Connect: true,
  Speak: true,
  Stream: true,
  UseVAD: true,
} as const;

const ClearTrustPermissions = {
  ViewChannel: null,
  Connect: null,
  Speak: null,
  Stream: null,
  UseVAD: null,
} as const;

const ClearAccessPermissions = {
  ViewChannel: null,
  Connect: null,
  Speak: null,
  Stream: null,
} as const;

const BlockPermissions = {
  ViewChannel: false,
  Connect: false,
  Speak: false,
  Stream: false,
} as const;

async function loadManaged(
  interaction: TempVcInteraction,
  services: ModuleServices,
  channelId: string,
): Promise<ManagedChannel | null> {
  const record = await findTempChannel(services, channelId);
  if (!record || record.guildId !== interaction.guildId) {
    await replyError(
      interaction,
      "Not managed",
      "That channel is not a managed temporary voice channel.",
    );
    return null;
  }
  const channel = await resolveGuildVoiceChannel(
    services,
    interaction.guildId,
    channelId,
  );
  if (!channel) {
    await replyError(
      interaction,
      "Channel missing",
      "That voice channel no longer exists.",
    );
    return null;
  }
  return { record, channel };
}

async function assertOwnerOrManage(
  interaction: TempVcInteraction,
  managed: ManagedChannel,
): Promise<boolean> {
  if (managed.record.ownerId === interaction.user.id) return true;
  const member = interaction.member as GuildMember | null;
  const permissions = interaction.memberPermissions ?? member?.permissions;
  if (permissions?.has?.(PermissionFlagsBits.ManageChannels)) return true;
  await replyError(
    interaction,
    "Not allowed",
    "Only the channel owner or a member with **Manage Channels** can do that.",
  );
  return false;
}

async function refreshNotice(
  interaction: TempVcInteraction,
  managed: ManagedChannel,
  notice?: string,
): Promise<void> {
  await showCard(
    interaction,
    buildControlPanel(managed.channel, managed.record, notice),
  );
}

async function replyOwnershipFailure(
  interaction: TempVcInteraction,
  outcome: OwnershipTransferOutcome,
  action: "claim" | "transfer",
): Promise<void> {
  if (outcome === "conflict") {
    await replyError(
      interaction,
      "Ownership changed",
      action === "claim"
        ? "Someone else claimed this channel first."
        : "The owner changed before the transfer completed. Try again.",
    );
    return;
  }
  if (outcome === "precondition") {
    await replyError(
      interaction,
      "Not allowed",
      "The channel state changed. The owner must be away and the new owner must be connected.",
    );
    return;
  }
  if (outcome === "busy") {
    await replyError(
      interaction,
      "Try again",
      "This channel is busy right now. Try again in a moment.",
    );
    return;
  }
  await replyError(
    interaction,
    action === "claim" ? "Claim failed" : "Transfer failed",
    "Ownership changed, but the channel permissions could not be updated.",
  );
}

async function runDiscordMutation(
  interaction: TempVcInteraction,
  action: () => Promise<unknown>,
  failureMessage: string,
): Promise<boolean> {
  try {
    await action();
    return true;
  } catch {
    await replyError(interaction, "Action failed", failureMessage);
    return false;
  }
}

async function applyLockState(
  interaction: TempVcInteraction,
  managed: ManagedChannel,
  locked: boolean,
): Promise<void> {
  const ok = await runDiscordMutation(
    interaction,
    () =>
      managed.channel.permissionOverwrites.edit(
        managed.channel.guild.roles.everyone.id,
        { Connect: !locked },
      ),
    locked ? "Could not lock the channel." : "Could not unlock the channel.",
  );
  if (!ok) return;
  await refreshNotice(
    interaction,
    managed,
    locked ? "Channel locked." : "Channel unlocked.",
  );
}

async function applyHideState(
  interaction: TempVcInteraction,
  managed: ManagedChannel,
  hidden: boolean,
): Promise<void> {
  const ok = await runDiscordMutation(
    interaction,
    () =>
      managed.channel.permissionOverwrites.edit(
        managed.channel.guild.roles.everyone.id,
        { ViewChannel: !hidden },
      ),
    hidden ? "Could not hide the channel." : "Could not unhide the channel.",
  );
  if (!ok) return;
  await refreshNotice(
    interaction,
    managed,
    hidden ? "Channel hidden." : "Channel visible.",
  );
}

async function openRenameModal(
  interaction: MessageComponentInteraction,
  channelId: string,
  current: string,
): Promise<void> {
  await showTextModal(interaction, {
    customId: TempVcIds.modalRename(channelId),
    title: "Rename channel",
    label: "Channel name",
    maxLength: 100,
    value: current,
  });
}

async function openLimitModal(
  interaction: MessageComponentInteraction,
  channelId: string,
  current: number,
): Promise<void> {
  await showTextModal(interaction, {
    customId: TempVcIds.modalLimit(channelId),
    title: "Set user limit",
    label: "User limit (0 = unlimited)",
    maxLength: 2,
    value: String(current),
  });
}

async function handlePanelAction(
  interaction: MessageComponentInteraction,
  managed: ManagedChannel,
  action: string,
): Promise<void> {
  const { channel } = managed;

  switch (action) {
    case "rename":
      await openRenameModal(interaction, channel.id, channel.name);
      return;
    case "limit":
      await openLimitModal(interaction, channel.id, channel.userLimit ?? 0);
      return;
    case "lock":
    case "unlock":
      await applyLockState(interaction, managed, action === "lock");
      return;
    case "hide":
    case "unhide":
      await applyHideState(interaction, managed, action === "hide");
      return;
    case "bitrate": {
      const maxBitrate = channel.guild.maximumBitrate ?? 96000;
      await showCard(
        interaction,
        bitrateCard(controlState(channel, managed.record), maxBitrate),
      );
      return;
    }
    case "kick":
    case "trust":
    case "untrust":
    case "block":
    case "unblock":
    case "transfer":
      await showCard(
        interaction,
        memberActionCard(action, controlState(channel, managed.record)),
      );
      return;
    case "delete":
      await showCard(
        interaction,
        deleteConfirmCard(controlState(channel, managed.record)),
      );
      return;
    default:
      await refreshNotice(
        interaction,
        managed,
        "That action is not available.",
      );
  }
}

async function handleMemberPick(
  interaction: TempVcInteraction,
  services: ModuleServices,
  action: string,
  channelId: string,
): Promise<void> {
  const managed = await loadManaged(interaction, services, channelId);
  if (!managed) return;
  if (!(await assertOwnerOrManage(interaction, managed))) return;

  const targetId = interaction.values?.[0];
  if (!isSnowflake(targetId)) {
    await replyError(interaction, "Invalid member", "Choose a valid member.");
    return;
  }

  const { channel, record } = managed;
  if (
    ["kick", "block", "transfer"].includes(action) &&
    targetId === record.ownerId
  ) {
    await replyError(
      interaction,
      "Not allowed",
      action === "transfer"
        ? "That member already owns the channel."
        : "You cannot use that action on the channel owner.",
    );
    return;
  }

  if (action === "kick" || action === "transfer") {
    const target =
      channel.members.get(targetId) ??
      (await channel.guild.members.fetch(targetId).catch(() => null));
    if (!target || target.voice.channelId !== channel.id) {
      await replyError(
        interaction,
        "Not connected",
        action === "kick"
          ? "That member is not connected to this channel."
          : "The new owner must be connected to this channel.",
      );
      return;
    }
    if (action === "kick") {
      const ok = await runDiscordMutation(
        interaction,
        () => target.voice.disconnect("Removed by the temporary channel owner"),
        `Could not disconnect <@${targetId}>.`,
      );
      if (!ok) return;
      await refreshNotice(interaction, managed, `Kicked <@${targetId}>.`);
      return;
    }
    const outcome = await transferOwnership(
      services,
      record.guildId,
      channel.id,
      record.ownerId,
      targetId,
      { requireTargetPresent: true },
    );
    if (outcome === "ok") {
      await refreshNotice(
        interaction,
        { record: { ...record, ownerId: targetId }, channel },
        `Ownership transferred to <@${targetId}>.`,
      );
      return;
    }
    await replyOwnershipFailure(interaction, outcome, "transfer");
    return;
  }

  if (action === "trust") {
    const ok = await runDiscordMutation(
      interaction,
      () => channel.permissionOverwrites.edit(targetId, TrustPermissions),
      `Could not trust <@${targetId}>.`,
    );
    if (!ok) return;
    await refreshNotice(interaction, managed, `Trusted <@${targetId}>.`);
    return;
  }

  if (action === "untrust") {
    const ok = await runDiscordMutation(
      interaction,
      () => channel.permissionOverwrites.edit(targetId, ClearTrustPermissions),
      `Could not untrust <@${targetId}>.`,
    );
    if (!ok) return;
    await refreshNotice(interaction, managed, `Untrusted <@${targetId}>.`);
    return;
  }

  if (action === "block") {
    const overwriteOk = await runDiscordMutation(
      interaction,
      () => channel.permissionOverwrites.edit(targetId, BlockPermissions),
      `Could not block <@${targetId}>.`,
    );
    if (!overwriteOk) return;
    const target = channel.members.get(targetId);
    if (target) {
      const disconnectOk = await runDiscordMutation(
        interaction,
        () => target.voice.disconnect("Blocked from the temporary channel"),
        `Blocked <@${targetId}>, but could not disconnect them.`,
      );
      if (!disconnectOk) return;
    }
    await refreshNotice(interaction, managed, `Blocked <@${targetId}>.`);
    return;
  }

  if (action === "unblock") {
    const ok = await runDiscordMutation(
      interaction,
      () => channel.permissionOverwrites.edit(targetId, ClearAccessPermissions),
      `Could not unblock <@${targetId}>.`,
    );
    if (!ok) return;
    await refreshNotice(interaction, managed, `Unblocked <@${targetId}>.`);
    return;
  }

  await refreshNotice(interaction, managed, "That action is not available.");
}

async function handlePanelInteraction(
  interaction: TempVcInteraction,
  services: ModuleServices,
  customId: string,
): Promise<void> {
  const claimId = stripPrefix(customId, TempVcPrefixes.claim);
  if (claimId) {
    const managed = await loadManaged(interaction, services, claimId);
    if (!managed) return;
    if (!managed.channel.members.has(interaction.user.id)) {
      await replyError(
        interaction,
        "Join first",
        "You must be connected to the channel to claim it.",
      );
      return;
    }
    if (managed.record.ownerId === interaction.user.id) {
      await replyError(
        interaction,
        "Already owner",
        "You already own this channel.",
      );
      return;
    }
    const previousOwner = managed.record.ownerId;
    if (managed.channel.members.has(previousOwner)) {
      await replyError(
        interaction,
        "Owner present",
        "The current owner is still connected. Ownership can only be claimed when they leave.",
      );
      return;
    }
    const outcome = await transferOwnership(
      services,
      managed.record.guildId,
      managed.channel.id,
      previousOwner,
      interaction.user.id,
      { requireOwnerAbsent: true, requireTargetPresent: true },
    );
    if (outcome === "ok") {
      await refreshNotice(
        interaction,
        {
          record: { ...managed.record, ownerId: interaction.user.id },
          channel: managed.channel,
        },
        "You now own this channel.",
      );
      return;
    }
    await replyOwnershipFailure(interaction, outcome, "claim");
    return;
  }

  const lockToggleId = stripPrefix(customId, TempVcPrefixes.lockToggle);
  if (lockToggleId) {
    const managed = await loadManaged(interaction, services, lockToggleId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    const current = controlState(managed.channel, managed.record);
    await applyLockState(interaction, managed, !current.locked);
    return;
  }

  const hideToggleId = stripPrefix(customId, TempVcPrefixes.hideToggle);
  if (hideToggleId) {
    const managed = await loadManaged(interaction, services, hideToggleId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    const current = controlState(managed.channel, managed.record);
    await applyHideState(interaction, managed, !current.hidden);
    return;
  }

  const renameBtnId = stripPrefix(customId, TempVcPrefixes.renameBtn);
  if (renameBtnId) {
    if (!interaction.isMessageComponent()) return;
    const managed = await loadManaged(interaction, services, renameBtnId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    await openRenameModal(
      interaction,
      managed.channel.id,
      managed.channel.name,
    );
    return;
  }

  const limitBtnId = stripPrefix(customId, TempVcPrefixes.limitBtn);
  if (limitBtnId) {
    if (!interaction.isMessageComponent()) return;
    const managed = await loadManaged(interaction, services, limitBtnId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    await openLimitModal(
      interaction,
      managed.channel.id,
      managed.channel.userLimit ?? 0,
    );
    return;
  }

  const bitratePickId = stripPrefix(customId, TempVcPrefixes.bitratePick);
  if (bitratePickId) {
    const managed = await loadManaged(interaction, services, bitratePickId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    const raw = interaction.values?.[0];
    const bitrate = Number.parseInt(String(raw ?? ""), 10);
    const maxBitrate = managed.channel.guild.maximumBitrate ?? 96000;
    if (!Number.isInteger(bitrate) || bitrate < 8000 || bitrate > maxBitrate) {
      await replyError(
        interaction,
        "Invalid bitrate",
        `Choose a bitrate from 8000 to ${maxBitrate} bps.`,
      );
      return;
    }
    const ok = await runDiscordMutation(
      interaction,
      () => managed.channel.setBitrate(bitrate),
      "Could not update the channel bitrate.",
    );
    if (!ok) return;
    await refreshNotice(
      interaction,
      managed,
      `Bitrate set to ${bitrateLabel(bitrate)}.`,
    );
    return;
  }

  const refreshId = stripPrefix(customId, TempVcPrefixes.refresh);
  if (refreshId) {
    const managed = await loadManaged(interaction, services, refreshId);
    if (!managed) return;
    await refreshNotice(interaction, managed, undefined);
    return;
  }

  const deleteId = stripPrefix(customId, TempVcPrefixes.delete);
  if (deleteId) {
    const managed = await loadManaged(interaction, services, deleteId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    const name = managed.channel.name;
    const deleted = await deleteTempVoiceChannel(
      services,
      managed.record.guildId,
      managed.channel.id,
    );
    if (deleted) {
      await replySuccess(
        interaction,
        "Channel deleted",
        `Deleted **${name}**.`,
      );
    } else {
      await replyError(
        interaction,
        "Delete failed",
        "The channel could not be deleted.",
      );
    }
    return;
  }

  const renameId = stripPrefix(customId, TempVcPrefixes.modalRename);
  if (renameId) {
    const managed = await loadManaged(interaction, services, renameId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    const value = String(
      interaction.fields?.getTextInputValue("value") ?? "",
    ).trim();
    if (value.length === 0) {
      await replyError(
        interaction,
        "Invalid name",
        "The channel name cannot be empty.",
      );
      return;
    }
    const ok = await runDiscordMutation(
      interaction,
      () => managed.channel.setName(value.slice(0, 100)),
      "Could not rename the channel.",
    );
    if (!ok) return;
    await refreshNotice(
      interaction,
      managed,
      `Renamed to **${value.slice(0, 100)}**.`,
    );
    return;
  }

  const limitId = stripPrefix(customId, TempVcPrefixes.modalLimit);
  if (limitId) {
    const managed = await loadManaged(interaction, services, limitId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    const raw = String(
      interaction.fields?.getTextInputValue("value") ?? "",
    ).trim();
    const limit = Number.parseInt(raw, 10);
    if (!Number.isInteger(limit) || limit < 0 || limit > 99) {
      await replyError(
        interaction,
        "Invalid limit",
        "Enter a number from 0 to 99.",
      );
      return;
    }
    const ok = await runDiscordMutation(
      interaction,
      () => managed.channel.setUserLimit(limit),
      "Could not update the user limit.",
    );
    if (!ok) return;
    await refreshNotice(
      interaction,
      managed,
      `User limit set to ${limit === 0 ? "unlimited" : limit}.`,
    );
    return;
  }

  const pickId = stripPrefix(customId, TempVcPrefixes.pick);
  if (pickId) {
    const separator = pickId.indexOf(":");
    const action = separator >= 0 ? pickId.slice(0, separator) : "";
    const channelId = separator >= 0 ? pickId.slice(separator + 1) : "";
    if (action && channelId) {
      await handleMemberPick(interaction, services, action, channelId);
      return;
    }
  }

  const panelId = stripPrefix(customId, TempVcPrefixes.panel);
  if (panelId) {
    const managed = await loadManaged(interaction, services, panelId);
    if (!managed) return;
    if (!(await assertOwnerOrManage(interaction, managed))) return;
    const action = interaction.values?.[0];
    if (typeof action === "string") {
      if (!interaction.isMessageComponent()) return;
      await handlePanelAction(interaction, managed, action);
      return;
    }
  }

  await replyError(
    interaction,
    "Control expired",
    "That control is no longer available. Run `/tempvc` for a fresh panel.",
  );
}

export async function handleTempVcInteraction(
  interaction: Interaction,
  services: ModuleServices,
): Promise<boolean> {
  if (!interaction.isMessageComponent() && !interaction.isModalSubmit()) {
    return false;
  }
  const customId = interaction.customId;
  if (!customId.startsWith("tempvc:")) {
    return false;
  }
  const guildId = requireGuildId(interaction.guildId);
  if (!guildId) {
    await replyError(
      interaction,
      "Server only",
      "Temporary voice controls only work inside a server.",
    );
    return true;
  }
  if (!isModuleEnabled(services, guildId)) {
    await replyError(
      interaction,
      "Module disabled",
      "The tempvc module is disabled on this server.",
    );
    return true;
  }

  try {
    if (
      customId.startsWith(TempVcPrefixes.admin) ||
      customId.startsWith(TempVcPrefixes.cfg)
    ) {
      await handleAdminInteraction(interaction, services, customId);
      return true;
    }
    await handlePanelInteraction(interaction, services, customId);
    return true;
  } catch (error) {
    services.observability?.logger?.error?.("tempvc interaction failed", {
      error,
      customId,
    });
    await replyError(
      interaction,
      "Something went wrong",
      "That action could not be completed. Try again.",
    );
    return true;
  }
}
