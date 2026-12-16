import { errorMessage, safeFetchImage } from "@lumi/module-kit";
import {
  type CardReply,
  createActionButton,
  createBackButton,
  ephemeralCard,
  makeCard,
  makeErrorCard,
  makeSuccessCard,
  row,
  settingRow,
} from "@lumi/ui";
import {
  ActionRowBuilder,
  ButtonStyle,
  FileUploadBuilder,
  LabelBuilder,
  ModalBuilder,
  type ModalSubmitInteraction,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { BotServices } from "../../core/contracts.js";
import { getOwnerPolicy } from "../../core/ownerPolicy.js";
import { type PanelInteraction, showPanel } from "./common.js";

export const FixedBioFooter = "Source code: https://github.com/lumi-devs/Lumi";
const MaxCustomBioLength = 120;

export function formatBotBio(customBio: string | null | undefined): string {
  const trimmed = customBio?.trim() ?? "";
  return trimmed ? `${trimmed}\n\n${FixedBioFooter}` : FixedBioFooter;
}

function brandingDisabledCard(): CardReply {
  return makeErrorCard("Branding disabled", [
    {
      label: "Why",
      value: "Server-specific bot branding is currently disabled by the bot owner.",
    },
  ]);
}

export async function renderBrandingPanel(
  interaction: PanelInteraction,
  services: BotServices,
): Promise<CardReply> {
  const guild = interaction.guild;
  const policy = await getOwnerPolicy(services.db);
  if (!guild) {
    return makeErrorCard("Server only", "Branding only works inside a server.");
  }
  if (!policy.allowServerBranding) {
    return makeCard(
      "warning",
      "🎨 Server Branding",
      "Server-specific bot branding is disabled by the bot owner.",
      {
        breadcrumbs: ["Hub", "Settings", "Branding"],
        actionRows: [row(createBackButton("lumi:settings", "Back to Settings"))],
        separatorAboveActionRows: true,
      },
    );
  }

  const me =
    guild.members.me ??
    (await guild.members.fetchMe().catch(() => null));
  const avatarUrl = me?.avatarURL({ size: 256 }) ?? null;
  const bannerUrl = me?.bannerURL({ size: 512 }) ?? null;
  const bioValue = await services.db.moduleData
    .get<string>(guild.id, "core", guild.id, "branding:bio")
    .catch(() => null);
  const customBio =
    typeof bioValue === "string" && bioValue.length > 0 ? bioValue : null;

  const sections = [
    settingRow(
      [
        `🖼️ **Profile Picture** - ${avatarUrl ? "Custom server avatar set" : "Using global avatar"}`,
        avatarUrl
          ? `-# [Current avatar](${avatarUrl})`
          : "-# Upload an image file to set a server-specific avatar.",
      ],
      {
        customId: "lumi:branding:avatar",
        label: "Upload",
        emoji: "🖼️",
        style: ButtonStyle.Primary,
      },
    ),
    settingRow(
      [
        `🏞️ **Banner** - ${bannerUrl ? "Custom server banner set" : "Using global banner"}`,
        bannerUrl
          ? `-# [Current banner](${bannerUrl})`
          : "-# Upload an image file to set a server-specific banner.",
      ],
      {
        customId: "lumi:branding:banner",
        label: "Upload",
        emoji: "🏞️",
        style: ButtonStyle.Primary,
      },
    ),
    settingRow(
      [
        `📝 **Bio** - ${customBio ? customBio : "Default"}`,
        `-# Always ends with: ${FixedBioFooter}`,
      ],
      {
        customId: "lumi:branding:bio",
        label: "Edit",
        emoji: "✏️",
        style: ButtonStyle.Primary,
      },
    ),
  ];

  const resetRow = row(
    createActionButton({
      customId: "lumi:branding:reset:avatar",
      label: "Reset Avatar",
      style: ButtonStyle.Secondary,
      disabled: !avatarUrl,
    }),
    createActionButton({
      customId: "lumi:branding:reset:banner",
      label: "Reset Banner",
      style: ButtonStyle.Secondary,
      disabled: !bannerUrl,
    }),
    createActionButton({
      customId: "lumi:branding:reset:bio",
      label: "Reset Bio",
      style: ButtonStyle.Secondary,
      disabled: !customBio,
    }),
  );

  return makeCard(
    undefined,
    `🎨 ${interaction.client.user?.username ?? "Lumi"} Server Branding`,
    "Customize how the bot appears in this server using Discord server profiles.",
    {
      breadcrumbs: ["Hub", "Settings", "Branding"],
      thumbnailUrl: avatarUrl ?? interaction.client.user?.displayAvatarURL({ size: 256 }),
      blocks: sections,
      footer: FixedBioFooter,
      actionRows: [
        resetRow,
        row(createBackButton("lumi:settings", "Back to Settings")),
      ],
      separatorAboveActionRows: true,
    },
  );
}

function fileUploadModal(kind: "avatar" | "banner"): ModalBuilder {
  const title =
    kind === "avatar" ? "Upload Server Avatar" : "Upload Server Banner";
  return new ModalBuilder()
    .setCustomId(`lumi:branding:modal:${kind}`)
    .setTitle(title)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(
          kind === "avatar"
            ? "Select profile picture (PNG, JPEG, WebP, GIF)"
            : "Select banner image (PNG, JPEG, WebP, GIF)",
        )
        .setFileUploadComponent(
          new FileUploadBuilder().setCustomId("file").setRequired(true),
        ),
    );
}

function bioModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId("lumi:branding:modal:bio")
    .setTitle("Edit Server Bio")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("bio")
          .setLabel(`Custom Bio (max ${MaxCustomBioLength} chars)`)
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder("Describe how Lumi is used in this server...")
          .setRequired(false)
          .setMaxLength(MaxCustomBioLength),
      ),
    );
}

const BrandingResetHandlers: Record<
  string,
  (
    guild: NonNullable<PanelInteraction["guild"]>,
    services: BotServices,
  ) => Promise<void>
> = {
  avatar: async (guild) => {
    await guild.members.editMe({ avatar: null });
  },
  banner: async (guild) => {
    await guild.members.editMe({ banner: null });
  },
  bio: async (guild, services) => {
    await guild.members.editMe({ bio: formatBotBio(null) });
    await services.db.moduleData.delete(
      guild.id,
      "core",
      guild.id,
      "branding:bio",
    );
  },
};

const BrandingActionHandlers: Record<
  string,
  (
    interaction: PanelInteraction,
    services: BotServices,
    target?: string,
  ) => Promise<void>
> = {
  open: async (interaction, services) => {
    await showPanel(interaction, () =>
      renderBrandingPanel(interaction, services),
    );
  },
  avatar: async (interaction) => {
    if (interaction.isButton()) {
      await interaction.showModal(fileUploadModal("avatar"));
    }
  },
  banner: async (interaction) => {
    if (interaction.isButton()) {
      await interaction.showModal(fileUploadModal("banner"));
    }
  },
  bio: async (interaction) => {
    if (interaction.isButton()) {
      await interaction.showModal(bioModal());
    }
  },
  reset: async (interaction, services, target) => {
    const guild = interaction.guild;
    const reset = target ? BrandingResetHandlers[target] : undefined;
    if (!guild || !reset) return;
    try {
      await reset(guild, services);
      await showPanel(interaction, () =>
        renderBrandingPanel(interaction, services),
      );
    } catch (error) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Branding reset failed", [
            { label: "Error", value: errorMessage(error) },
          ]),
        ),
      );
    }
  },
};

export async function handleBrandingAction(
  interaction: PanelInteraction,
  services: BotServices,
  subAction: string,
  target?: string,
): Promise<void> {
  const policy = await getOwnerPolicy(services.db);
  if (!policy.allowServerBranding) {
    await interaction.reply(ephemeralCard(brandingDisabledCard()));
    return;
  }
  const handler = BrandingActionHandlers[subAction];
  if (handler) {
    await handler(interaction, services, target);
  }
}

async function applyBrandingImage(
  interaction: ModalSubmitInteraction,
  guild: NonNullable<ModalSubmitInteraction["guild"]>,
  kind: "avatar" | "banner",
): Promise<void> {
  const files = interaction.fields.getUploadedFiles("file", false);
  const attachment = files?.first();
  if (!attachment) {
    await interaction.editReply(
      ephemeralCard(makeErrorCard("No file", "Please attach an image file.")),
    );
    return;
  }
  const fetched = await safeFetchImage(attachment.url, {
    maxBytes: 8 * 1024 * 1024,
  });
  await guild.members.editMe(
    kind === "avatar" ? { avatar: fetched.buffer } : { banner: fetched.buffer },
  );
  await interaction.editReply(
    ephemeralCard(
      makeSuccessCard(
        kind === "avatar" ? "Server Avatar Updated" : "Server Banner Updated",
        [{ label: "File", value: attachment.name }],
      ),
    ),
  );
}

const BrandingModalHandlers: Record<
  string,
  (
    interaction: ModalSubmitInteraction,
    guild: NonNullable<ModalSubmitInteraction["guild"]>,
    services: BotServices,
  ) => Promise<void>
> = {
  bio: async (interaction, guild, services) => {
    const rawBio = interaction.fields.getTextInputValue("bio").trim();
    const formatted = formatBotBio(rawBio);
    await guild.members.editMe({ bio: formatted });
    if (rawBio) {
      await services.db.moduleData.set(
        guild.id,
        "core",
        guild.id,
        "branding:bio",
        rawBio,
      );
    } else {
      await services.db.moduleData.delete(
        guild.id,
        "core",
        guild.id,
        "branding:bio",
      );
    }
    await interaction.editReply(
      ephemeralCard(
        makeSuccessCard("Server Bio Updated", [
          { label: "Bio", value: formatted },
        ]),
      ),
    );
  },
  avatar: (interaction, guild) =>
    applyBrandingImage(interaction, guild, "avatar"),
  banner: (interaction, guild) =>
    applyBrandingImage(interaction, guild, "banner"),
};

export async function handleBrandingModal(
  interaction: ModalSubmitInteraction,
  services: BotServices,
  kind: string,
): Promise<void> {
  const policy = await getOwnerPolicy(services.db);
  if (!policy.allowServerBranding) {
    await interaction.reply(ephemeralCard(brandingDisabledCard()));
    return;
  }

  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Server only", "Branding only works inside a server."),
      ),
    );
    return;
  }

  const handler = BrandingModalHandlers[kind];
  if (!handler) return;

  await interaction.deferReply({ flags: 64 });
  try {
    await handler(interaction, guild, services);
  } catch (error) {
    await interaction.editReply(
      ephemeralCard(
        makeErrorCard("Branding update failed", [
          { label: "Error", value: errorMessage(error) },
        ]),
      ),
    );
  }
}
