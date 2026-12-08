import {
  type CardReply,
  type CardRow,
  type CardSection,
  confirmCard,
  createActionButton,
  createChannelSelectMenu,
  createStringSelectMenu,
  row,
  settingsCard,
} from "@lumi/ui";
import { ButtonStyle, ChannelType, type Guild } from "discord.js";
import { TempVcIds } from "./ids.js";
import type { TempVcConfig, TempVcGenerator } from "./panel.js";
import { bitrateLabel, limitLabel } from "./ui.js";

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const code = (text: string): string => `\`${text.replace(/`/g, "'")}\``;

function generatorName(
  guild: Guild | null,
  generator: TempVcGenerator,
): string {
  return (
    guild?.channels.cache.get(generator.channelId)?.name ?? generator.channelId
  );
}

export function adminPanelCard(
  guild: Guild | null,
  config: TempVcConfig,
  notice?: string,
): CardReply {
  const generators = config.generators;
  const rows: (string | CardRow)[] = [];
  if (notice) rows.push(notice);
  const maxVisible = notice ? 3 : 4;
  if (generators.length === 0) {
    rows.push(
      "No generator channels yet. Pick a voice channel below to add one.",
    );
  } else {
    for (const generator of generators.slice(0, maxVisible)) {
      const template = generator.templateName ?? config.templateName;
      const limit = generator.userLimit ?? config.defaultUserLimit;
      rows.push({
        label: clip(generatorName(guild, generator), 80),
        value: `<#${generator.channelId}> · ${code(template)} · limit ${limitLabel(limit)}`,
      });
    }
    if (generators.length > maxVisible) {
      rows.push(`-# ${generators.length - maxVisible} more not shown.`);
    }
  }

  const sections: CardSection[] = [
    { label: "Generators", rows },
    {
      label: "Defaults",
      rows: [
        {
          label: "Category",
          value: config.categoryId ? `<#${config.categoryId}>` : "Not set",
        },
        { label: "Name template", value: code(config.templateName) },
        { label: "User limit", value: limitLabel(config.defaultUserLimit) },
      ],
    },
  ];

  const actions = [
    row(
      createChannelSelectMenu({
        customId: TempVcIds.adminAdd,
        placeholder: "Add a generator voice channel...",
        channelTypes: [ChannelType.GuildVoice],
        minValues: 1,
        maxValues: 1,
      }),
    ),
  ];

  if (generators.length > 0) {
    actions.push(
      row(
        createStringSelectMenu({
          customId: TempVcIds.adminPick,
          placeholder: "Manage a generator...",
          options: generators.slice(0, 25).map((generator) => ({
            label: clip(generatorName(guild, generator), 100),
            value: generator.channelId,
            description: clip(
              `Template ${generator.templateName ?? config.templateName} · limit ${limitLabel(generator.userLimit ?? config.defaultUserLimit)}`,
              100,
            ),
          })),
        }),
      ),
    );
  }

  actions.push(
    row(
      createActionButton({
        customId: TempVcIds.adminConfig,
        label: "Module settings",
        emoji: "⚙️",
        style: ButtonStyle.Secondary,
      }),
    ),
  );

  return settingsCard(
    "🔊 Temp VC generators",
    "Join-to-create voice channels",
    sections,
    actions,
    {
      breadcrumbs: ["Temp VC", "Admin"],
      footer: `${generators.length} generator${generators.length === 1 ? "" : "s"}`,
    },
  );
}

export function generatorManageCard(
  guild: Guild | null,
  generator: TempVcGenerator,
  config: TempVcConfig,
  notice?: string,
): CardReply {
  const name = generatorName(guild, generator);
  const template = generator.templateName ?? config.templateName;
  const limit = generator.userLimit ?? config.defaultUserLimit;
  const rows: (string | CardRow)[] = [];
  if (notice) rows.push(notice);
  rows.push(
    { label: "Channel", value: `<#${generator.channelId}>` },
    { label: "Name template", value: code(template) },
    { label: "User limit", value: limitLabel(limit) },
    {
      label: "Category",
      value: config.categoryId ? `<#${config.categoryId}>` : "Not set",
    },
  );

  return settingsCard(
    `🔊 ${clip(name, 80)}`,
    "Generator settings",
    [{ rows }],
    [
      row(
        createActionButton({
          customId: TempVcIds.adminRename(generator.channelId),
          label: "Rename",
          emoji: "✏️",
          style: ButtonStyle.Secondary,
        }),
        createActionButton({
          customId: TempVcIds.adminLimit(generator.channelId),
          label: "Set limit",
          emoji: "🔢",
          style: ButtonStyle.Secondary,
        }),
        createActionButton({
          customId: TempVcIds.adminRemove(generator.channelId),
          label: "Remove",
          emoji: "🗑️",
          style: ButtonStyle.Danger,
        }),
        createActionButton({
          customId: TempVcIds.adminBack,
          label: "← Back",
          style: ButtonStyle.Secondary,
        }),
      ),
    ],
    {
      breadcrumbs: ["Temp VC", "Admin", clip(name, 60)],
      footer: "Settings apply to channels created here",
    },
  );
}

export function generatorRemoveCard(
  guild: Guild | null,
  generator: TempVcGenerator,
): CardReply {
  const name = generatorName(guild, generator);
  return confirmCard(
    "Remove generator",
    [
      `You are about to stop using **${clip(name, 80)}** as a generator.`,
      "The voice channel is not deleted. Existing temporary channels stay.",
    ],
    {
      confirmId: TempVcIds.adminRemoveConfirm(generator.channelId),
      cancelId: TempVcIds.adminRemoveCancel(generator.channelId),
      confirmLabel: "Remove generator",
      cancelLabel: "Cancel",
      danger: true,
      footer: "Join-to-create stops for this channel",
    },
  );
}

const configEditOptions = [
  {
    label: "Name template",
    value: "templateName",
    emoji: "✏️",
    description: "Use {user} for the member's display name",
  },
  {
    label: "Default user limit",
    value: "defaultUserLimit",
    emoji: "🔢",
    description: "0 means unlimited",
  },
  {
    label: "Default bitrate",
    value: "defaultBitrate",
    emoji: "🎚️",
    description: "8000 to 384000 bps",
  },
  {
    label: "Max channels",
    value: "maxChannels",
    emoji: "📚",
    description: "Guild-wide temporary channel cap",
  },
  {
    label: "Max per user",
    value: "maxPerUser",
    emoji: "👤",
    description: "Channels one member may own",
  },
  {
    label: "Empty timeout",
    value: "emptyTimeoutMs",
    emoji: "⏱️",
    description: "Milliseconds before an empty channel is deleted",
  },
  {
    label: "Create cooldown",
    value: "createCooldownMs",
    emoji: "⏳",
    description: "Milliseconds between channel creations (0 = off)",
  },
  {
    label: "Delete on owner leave",
    value: "ownerLeaveDelete",
    emoji: "🚪",
    description: "Delete the channel when its owner disconnects",
  },
];

export function configPanelCard(
  config: TempVcConfig,
  notice?: string,
): CardReply {
  const rows: (string | CardRow)[] = [];
  if (notice) rows.push(notice);
  const sections: CardSection[] = [
    {
      label: "Defaults",
      rows: [
        ...rows,
        {
          label: "Category",
          value: config.categoryId ? `<#${config.categoryId}>` : "Not set",
        },
        { label: "Name template", value: code(config.templateName) },
        { label: "Default limit", value: limitLabel(config.defaultUserLimit) },
        { label: "Default bitrate", value: bitrateLabel(config.defaultBitrate) },
      ],
    },
    {
      label: "Limits",
      rows: [
        { label: "Max channels", value: String(config.maxChannels) },
        { label: "Max per user", value: String(config.maxPerUser) },
        {
          label: "Empty timeout",
          value: `${Math.round(config.emptyTimeoutMs / 1000)}s`,
        },
        {
          label: "Create cooldown",
          value: `${Math.round(config.createCooldownMs / 1000)}s`,
        },
        {
          label: "Delete on owner leave",
          value: config.ownerLeaveDelete ? "On" : "Off",
        },
      ],
    },
  ];

  return settingsCard(
    "⚙️ Temp VC settings",
    "Defaults for new temporary channels",
    sections,
    [
      row(
        createChannelSelectMenu({
          customId: TempVcIds.cfgCategory,
          placeholder: "Set the channel category...",
          channelTypes: [ChannelType.GuildCategory],
          minValues: 1,
          maxValues: 1,
        }),
      ),
      row(
        createStringSelectMenu({
          customId: TempVcIds.cfgEdit,
          placeholder: "Edit a setting...",
          options: configEditOptions,
        }),
      ),
      row(
        createActionButton({
          customId: TempVcIds.adminBack,
          label: "← Back",
          style: ButtonStyle.Secondary,
        }),
      ),
    ],
    {
      breadcrumbs: ["Temp VC", "Admin", "Settings"],
      footer: "Per-generator settings override these defaults",
    },
  );
}
