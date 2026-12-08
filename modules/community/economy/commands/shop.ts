import type {
  CommandDefinition,
  ComponentHandlerDefinition,
  ModuleServices,
} from "@lumi/module-kit";
import {
  type CardReply,
  type CardSection,
  cardCreateOptions,
  confirmCard,
  ephemeralCard,
  formatPageFooter,
  makeCard,
  makeEmptyCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
  mediaCard,
  type RenderedImage,
  renderAttachment,
  renderImage,
} from "@lumi/ui";
import {
  type ButtonInteraction,
  type Guild,
  SlashCommandBuilder,
} from "discord.js";
import { getEconomyConfig } from "../config.js";
import { formatMoney, requireGuild } from "../format.js";
import {
  type PurchaseResult,
  purchaseShopRole,
  type ShopRoleItem,
} from "../purchase.js";
import type { ShopCardData, ShopItemData } from "../shopCard.js";
import { getOrCreateUser } from "../store.js";

const ShopPerPage = 4;
export const BuyPrefix = "economy:buy" as const;

const clip = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

function itemRows(
  items: readonly { name: string; price: number; roleId: string; description: string }[],
  symbol: string,
): string[] {
  return items.map(
    (item) =>
      `**${item.name}** — ${formatMoney(symbol, item.price)}\n-# Grants <@&${item.roleId}>${item.description ? ` · ${item.description}` : ""}`,
  );
}

export const shopDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("shop")
    .setDescription("View the server shop")
    .addIntegerOption((option) =>
      option
        .setName("page")
        .setDescription("Page number")
        .setMinValue(1)
        .setRequired(false),
    ),
  async execute(interaction, services) {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const requestedPage = interaction.options.getInteger("page") ?? 1;
    const config = await getEconomyConfig(services, guild.id);
    const symbol = config.currencySymbol;
    const currencyName = config.currencyName;
    const items = config.shopItems;
    const totalPages = Math.max(1, Math.ceil(items.length / ShopPerPage));
    const page = Math.min(Math.max(1, requestedPage), totalPages);
    const paginatedItems = items.slice(
      (page - 1) * ShopPerPage,
      page * ShopPerPage,
    );

    if (paginatedItems.length === 0) {
      await interaction.reply(
        ephemeralCard(
          makeEmptyCard(
            "Shop is empty",
            "No items are on sale in this server.",
            "An administrator can add items under Economy in `/lumi`.",
          ),
        ),
      );
      return;
    }

    const sections: CardSection[] = [
      { label: "Items", rows: itemRows(paginatedItems, symbol) },
    ];
    const options = {
      subtitle: `${guild.name} · ${currencyName}`,
      thumbnailUrl: guild.iconURL({ size: 256, extension: "png" }) ?? undefined,
      footer: formatPageFooter(page - 1, totalPages, items.length),
    };

    const shopItems: ShopItemData[] = paginatedItems.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      price: item.price,
      type: item.type,
      roleId: item.roleId,
      currencySymbol: symbol,
    }));

    const cardData: ShopCardData = {
      guildName: guild.name,
      guildIconUrl: guild.iconURL({ size: 256, extension: "png" }),
      currencyName,
      currencySymbol: symbol,
      items: shopItems,
      page,
      totalPages,
    };

    let rendered: RenderedImage | null = null;
    try {
      const { generateShopCard } = await import("../shopCard.js");
      rendered = await renderImage(await generateShopCard(cardData), {
        name: "shop",
      });
    } catch (error) {
      services.observability?.logger?.warn?.(
        "[economy] shop card generation failed",
        { error },
      );
    }

    if (rendered) {
      await interaction.reply({
        ...ephemeralCard(
          mediaCard("Shop", sections, rendered.reference, [], options),
        ),
        files: [renderAttachment(rendered)],
      });
      return;
    }

    await interaction.reply(
      ephemeralCard(makeCard("info", "Shop", sections, options)),
    );
  },
};

function purchaseSections(
  item: ShopRoleItem,
  symbol: string,
  balance: bigint,
): CardSection[] {
  return [
    {
      label: "Purchase",
      rows: [
        { label: "Item", value: item.name },
        { label: "What you get", value: `<@&${item.roleId}>` },
        { label: "Price", value: formatMoney(symbol, BigInt(item.price)) },
        { label: "Wallet", value: formatMoney(symbol, balance) },
      ],
    },
  ];
}

function purchaseFailureCard(
  result: Extract<PurchaseResult, { ok: false }>,
  item: ShopRoleItem,
  symbol: string,
  wallet: bigint,
): CardReply {
  const price = BigInt(item.price);
  switch (result.reason) {
    case "role_missing":
      return makeErrorCard(
        "Role unavailable",
        "The role for this item no longer exists. Ask an administrator to fix or remove the item in `/lumi`.",
      );
    case "unmanageable":
      return makeErrorCard("Purchase unavailable", [
        {
          rows: [
            result.detail ?? "I cannot grant this role.",
            "**Next** — Move my highest role above the item role, then run `/buy` again.",
          ],
        },
      ]);
    case "already_owned":
      return makeInfoCard(
        "Already owned",
        "You already have this role, so nothing was charged. Pick another item with `/shop`.",
      );
    case "insufficient_funds": {
      const short = price > wallet ? price - wallet : 0n;
      return makeErrorCard("Not enough funds", [
        {
          rows: [
            { label: "Price", value: formatMoney(symbol, price) },
            { label: "Wallet", value: formatMoney(symbol, wallet) },
            ...(short > 0n
              ? [{ label: "Short by", value: formatMoney(symbol, short) }]
              : []),
            "**Next** — Earn more with `/work` or `/daily`, then run `/buy` again.",
          ],
        },
      ]);
    }
    case "refund_failed":
      return makeErrorCard(
        "Purchase incomplete",
        "I could not grant the role and the refund did not complete. Run `/buy` with the same item to finish or refund it. Do not buy a different item first.",
      );
    case "delivery_failed":
      return makeErrorCard("Purchase failed", [
        {
          rows: [
            result.detail ?? "I could not grant the role.",
            "The charge was refunded, so nothing was lost. Run `/buy` again once the item is fixed.",
          ],
        },
      ]);
    default:
      return makeErrorCard(
        "Purchase failed",
        "The purchase did not complete. Run `/buy` again to retry; if it keeps failing, ask an administrator to check my role permissions.",
      );
  }
}

async function renderPurchaseResult(
  services: ModuleServices,
  guild: Guild,
  userId: string,
  item: ShopRoleItem,
  symbol: string,
  result: PurchaseResult,
): Promise<CardReply> {
  if (result.ok) {
    return makeSuccessCard(
      "Purchase complete",
      purchaseSections(item, symbol, result.balance),
      { footer: "The role is on your account now." },
    );
  }
  const balance = await services.db.economy
    .getBalance(guild.id, userId)
    .catch(() => null);
  return purchaseFailureCard(result, item, symbol, balance?.balance ?? 0n);
}

export const buyDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("buy")
    .setDescription("Buy an item from the shop")
    .addStringOption((option) =>
      option
        .setName("item")
        .setDescription("Item ID to buy")
        .setRequired(true)
        .setAutocomplete(true),
    ),
  async execute(interaction, services) {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const itemId = interaction.options.getString("item", true);
    const guildId = guild.id;
    const userId = interaction.user.id;
    const config = await getEconomyConfig(services, guildId);
    const symbol = config.currencySymbol;
    const item = config.shopItems.find((entry) => entry.id === itemId);

    if (!item) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Item not found",
            "That item is not in the shop. Run `/shop` to see what is on sale.",
          ),
        ),
      );
      return;
    }

    const user = await getOrCreateUser(services, guildId, userId, config);
    const price = BigInt(item.price);
    const after = user.balance - price;
    const sections: CardSection[] = [
      {
        label: "Purchase",
        rows: [
          { label: "What you get", value: `<@&${item.roleId}>` },
          { label: "Price", value: formatMoney(symbol, price) },
          { label: "Wallet", value: formatMoney(symbol, user.balance) },
          {
            label: "After purchase",
            value:
              after >= 0n
                ? formatMoney(symbol, after)
                : `Short by ${formatMoney(symbol, -after)}`,
          },
          ...(item.description
            ? [{ label: "Details", value: clip(item.description, 200) }]
            : []),
        ],
      },
    ];

    await interaction.reply(
      ephemeralCard(
        confirmCard(`Buy ${clip(item.name, 60)}`, sections, {
          confirmId: `${BuyPrefix}:confirm:${item.id}`,
          cancelId: `${BuyPrefix}:cancel`,
          confirmLabel: clip(`Buy for ${formatMoney(symbol, price)}`, 80),
          footer: `Nothing is charged until you confirm. Item ${item.id}`,
        }),
      ),
    );
  },
  async autocomplete(interaction, services) {
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.respond([]);
      return;
    }

    const focused = interaction.options.getFocused();
    const config = await getEconomyConfig(services, guildId);
    const choices = config.shopItems
      .filter((item) => item.name.toLowerCase().includes(focused.toLowerCase()))
      .slice(0, 25)
      .map((item) => ({
        name: `${item.name} (${config.currencySymbol} ${item.price})`,
        value: item.id,
      }));

    await interaction.respond(choices);
  },
};

async function handleBuyConfirm(
  interaction: ButtonInteraction,
  services: ModuleServices,
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) return;
  await interaction.deferUpdate();

  const itemId = interaction.customId.slice(`${BuyPrefix}:confirm:`.length);
  const config = await getEconomyConfig(services, guild.id);
  const item = config.shopItems.find((entry) => entry.id === itemId);
  if (!item) {
    await interaction
      .editReply(
        cardCreateOptions(
          makeErrorCard(
            "Item unavailable",
            "That item was removed from the shop. Run `/shop` to see what is on sale.",
          ),
        ) as never,
      )
      .catch(() => undefined);
    return;
  }

  try {
    const result = await purchaseShopRole(
      services,
      guild,
      interaction.user.id,
      item,
      BigInt(Math.max(0, Math.trunc(config.startingBalance))),
    );
    const card = await renderPurchaseResult(
      services,
      guild,
      interaction.user.id,
      item,
      config.currencySymbol,
      result,
    );
    await interaction.editReply(cardCreateOptions(card) as never);
  } catch (error) {
    services.observability?.logger?.error?.("[economy] purchase failed", {
      error,
      guildId: guild.id,
      userId: interaction.user.id,
      itemId,
    });
    await interaction
      .editReply(
        cardCreateOptions(
          makeErrorCard(
            "Purchase failed",
            "The purchase could not be completed. No money was taken. Run `/buy` again; if it keeps failing, ask an administrator to check my role permissions.",
          ),
        ) as never,
      )
      .catch(() => undefined);
  }
}

export const buyComponent: ComponentHandlerDefinition = {
  customIdPrefix: BuyPrefix,
  async handler(interaction, services) {
    if (!interaction.isButton()) return;
    if (interaction.customId === `${BuyPrefix}:cancel`) {
      await interaction
        .update(
          cardCreateOptions(
            makeInfoCard("Purchase cancelled", "Nothing was charged."),
          ) as never,
        )
        .catch(() => undefined);
      return;
    }
    if (!interaction.customId.startsWith(`${BuyPrefix}:confirm:`)) return;
    await handleBuyConfirm(interaction, services);
  },
};
