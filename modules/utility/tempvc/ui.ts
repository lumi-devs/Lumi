import {
  type CardAccent,
  type CardReply,
  type CardRow,
  confirmCard,
  createActionButton,
  createStringSelectMenu,
  createUserSelectMenu,
  makeCard,
  makeInfoCard,
  row,
} from "@lumi/ui";
import { ButtonStyle, SectionBuilder, TextDisplayBuilder, ThumbnailBuilder } from "discord.js";
import { type MemberAction, TempVcIds } from "./ids.js";

export interface ControlPanelState {
  channelId: string;
  channelName: string;
  ownerId: string;
  userLimit: number;
  bitrate: number;
  memberCount: number;
  locked: boolean;
  hidden: boolean;
  ownerPresent: boolean;
  ownerAvatarUrl?: string | null;
}

export const limitLabel = (limit: number): string =>
  limit === 0 ? "Unlimited" : String(limit);

/** Formats a Discord voice bitrate in bps as a human-readable kbps label. */
export const bitrateLabel = (bitrate: number): string =>
  `${Math.round(bitrate / 1000)} kbps`;

const memberActionMeta: Record<
  MemberAction,
  {
    emoji: string;
    title: string;
    placeholder: string;
    body: string;
    footer: string;
  }
> = {
  kick: {
    emoji: "👢",
    title: "Kick member",
    placeholder: "Choose a connected member...",
    body: "The selected member is disconnected from this channel.",
    footer: "Only members currently connected can be kicked",
  },
  trust: {
    emoji: "✅",
    title: "Trust member",
    placeholder: "Choose a member to trust...",
    body: "Trusted members can join, speak, and stream while the channel is locked.",
    footer: "Trust grants view, connect, speak, and stream access",
  },
  untrust: {
    emoji: "❌",
    title: "Untrust member",
    placeholder: "Choose a member to untrust...",
    body: "The selected member loses their explicit channel access.",
    footer: "Their access returns to the server defaults",
  },
  block: {
    emoji: "⛔",
    title: "Block member",
    placeholder: "Choose a member to block...",
    body: "The selected member is denied access and removed from the channel.",
    footer: "Blocked members cannot see or join this channel",
  },
  unblock: {
    emoji: "♻️",
    title: "Unblock member",
    placeholder: "Choose a member to unblock...",
    body: "The selected member regains the channel's default access.",
    footer: "Their explicit block is removed",
  },
  transfer: {
    emoji: "👑",
    title: "Transfer ownership",
    placeholder: "Choose the new owner...",
    body: "The selected member becomes the owner and can manage the channel.",
    footer: "Only members currently connected can receive ownership",
  },
};

const panelActions = [
  {
    label: "Set limit",
    value: "limit",
    emoji: "🔢",
    description: "Cap how many members can join",
  },
  {
    label: "Set bitrate",
    value: "bitrate",
    emoji: "🎚️",
    description: "Adjust audio quality for this channel",
  },
  {
    label: "Kick member",
    value: "kick",
    emoji: "👢",
    description: "Disconnect a member from the channel",
  },
  {
    label: "Trust member",
    value: "trust",
    emoji: "✅",
    description: "Grant a member access while locked",
  },
  {
    label: "Untrust member",
    value: "untrust",
    emoji: "❌",
    description: "Remove a member's explicit access",
  },
  {
    label: "Block member",
    value: "block",
    emoji: "⛔",
    description: "Deny a member access to the channel",
  },
  {
    label: "Unblock member",
    value: "unblock",
    emoji: "♻️",
    description: "Remove a member's block",
  },
  {
    label: "Transfer ownership",
    value: "transfer",
    emoji: "👑",
    description: "Give the channel to another member",
  },
  {
    label: "Delete channel",
    value: "delete",
    emoji: "🗑️",
    description: "Permanently delete this channel",
  },
] as const;

function avatarSection(url: string, lines: readonly string[]): SectionBuilder {
  return new SectionBuilder()
    .setThumbnailAccessory(new ThumbnailBuilder().setURL(url))
    .addTextDisplayComponents(
      ...lines.map((line) => new TextDisplayBuilder().setContent(line)),
    );
}

/** Renders the main temporary voice channel control panel card. */
export function controlPanelCard(
  state: ControlPanelState,
  notice?: string,
): CardReply {
  const accent: CardAccent = state.hidden
    ? "muted"
    : state.locked
      ? "warning"
      : "info";
  const stats = [
    `👥 Members: __**${state.memberCount}/${state.userLimit === 0 ? "∞" : state.userLimit}**__`,
    `🎚️ Bitrate: __**${bitrateLabel(state.bitrate)}**__`,
    `${state.locked ? "🔒" : "🔓"} Access: __**${state.locked ? "Locked" : "Open"}**__`,
    `${state.hidden ? "🙈" : "👁️"} Visibility: __**${state.hidden ? "Hidden" : "Visible"}**__`,
  ].join("\n");

  const parts = notice ? [notice, stats] : [stats];
  const details = state.ownerAvatarUrl
    ? avatarSection(state.ownerAvatarUrl, parts)
    : null;

  return makeCard(accent, state.channelName, details ? [] : parts, {
    subtitle: `👑 Owned by <@${state.ownerId}>${state.ownerPresent ? "" : " · owner away"}`,
    blocks: details ? [details] : [],
    footer: "Only the channel owner can use these controls.",
    footerSpacing: "large",
    separatorAboveActionRows: true,
    actionRows: [
      row(
        createActionButton({
          customId: TempVcIds.lockToggle(state.channelId),
          label: state.locked ? "Unlock" : "Lock",
          emoji: state.locked ? "🔓" : "🔒",
          style: state.locked ? ButtonStyle.Primary : ButtonStyle.Secondary,
        }),
        createActionButton({
          customId: TempVcIds.hideToggle(state.channelId),
          label: state.hidden ? "Unhide" : "Hide",
          emoji: state.hidden ? "👁️" : "🙈",
          style: state.hidden ? ButtonStyle.Primary : ButtonStyle.Secondary,
        }),
        createActionButton({
          customId: TempVcIds.renameBtn(state.channelId),
          label: "Rename",
          emoji: "✏️",
          style: ButtonStyle.Secondary,
        }),
        createActionButton({
          customId: TempVcIds.claim(state.channelId),
          label: "Claim",
          emoji: "👑",
          style: state.ownerPresent
            ? ButtonStyle.Secondary
            : ButtonStyle.Success,
          disabled: state.ownerPresent,
        }),
      ),
      row(
        createStringSelectMenu({
          customId: TempVcIds.panel(state.channelId),
          placeholder: "More actions...",
          options: panelActions,
        }),
      ),
    ],
  });
}

const BitratePresets = [32000, 64000, 96000, 128000, 256000, 384000] as const;

/** Renders the bitrate selection card for a temporary voice channel. */
export function bitrateCard(
  state: ControlPanelState,
  maxBitrate: number,
  notice?: string,
): CardReply {
  const filtered = BitratePresets.filter((b) => b <= maxBitrate);
  const presets =
    filtered.length > 0 ? filtered : [maxBitrate > 0 ? maxBitrate : 64000];
  const rows: (string | CardRow)[] = [];
  if (notice) rows.push(notice);
  rows.push(
    { label: "Current", value: bitrateLabel(state.bitrate) },
    { label: "Server maximum", value: bitrateLabel(maxBitrate) },
  );

  return makeInfoCard("🎚️ Set bitrate", [{ rows }], {
    breadcrumbs: ["Temp VC", state.channelName, "Bitrate"],
    footer: "Higher bitrates improve audio quality for listeners",
    separatorAboveActionRows: true,
    actionRows: [
      row(
        createStringSelectMenu({
          customId: TempVcIds.bitratePick(state.channelId),
          placeholder: "Choose a bitrate...",
          options: presets.map((b) => ({
            label: bitrateLabel(b),
            value: String(b),
            emoji: "🎚️",
            description:
              b === state.bitrate
                ? "Current bitrate"
                : `Set bitrate to ${bitrateLabel(b)}`,
          })),
        }),
      ),
      row(
        createActionButton({
          customId: TempVcIds.refresh(state.channelId),
          label: "← Back",
          style: ButtonStyle.Secondary,
        }),
      ),
    ],
  });
}

export function memberActionCard(
  action: MemberAction,
  state: ControlPanelState,
  notice?: string,
): CardReply {
  const meta = memberActionMeta[action];
  const rows: (string | CardRow)[] = [];
  if (notice) rows.push(notice);
  rows.push(meta.body, { label: "Channel", value: `<#${state.channelId}>` });

  return makeInfoCard(`${meta.emoji} ${meta.title}`, [{ rows }], {
    breadcrumbs: ["Temp VC", state.channelName, meta.title],
    footer: meta.footer,
    separatorAboveActionRows: true,
    actionRows: [
      row(
        createUserSelectMenu({
          customId: TempVcIds.pick(action, state.channelId),
          placeholder: meta.placeholder,
          minValues: 1,
          maxValues: 1,
        }),
      ),
      row(
        createActionButton({
          customId: TempVcIds.refresh(state.channelId),
          label: "← Back",
          style: ButtonStyle.Secondary,
        }),
      ),
    ],
  });
}

export function deleteConfirmCard(state: ControlPanelState): CardReply {
  const connected =
    state.memberCount === 1
      ? "1 member is connected and will be disconnected."
      : `${state.memberCount} members are connected and will be disconnected.`;
  return confirmCard(
    "Delete channel",
    [
      `You are about to delete **${state.channelName}**.`,
      connected,
      "This cannot be undone.",
    ],
    {
      confirmId: TempVcIds.delete(state.channelId),
      cancelId: TempVcIds.refresh(state.channelId),
      confirmLabel: "Delete channel",
      cancelLabel: "Cancel",
      danger: true,
      footer: "Only the owner or a member with Manage Channels can delete",
    },
  );
}
