import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  isSnowflake,
  type ModuleServices,
} from "@lumi/module-kit";
import { hasAdminAccess, permitActorFromInteraction } from "@lumi/permits";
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
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { clipText } from "../../../shared/markdown.js";
import {
  effectivePrice,
  getShopListings,
  onSale,
  type ShopItem,
  type ShopListing,
} from "../config.js";
import { formatMoney, requireGuild } from "../format.js";
import {
  type PurchaseResult,
  purchaseShopItem,
  stockKey,
} from "../purchase.js";
import type { ShopCardData, ShopItemData } from "../shopCard.js";
import { getOrCreateUser } from "../store.js";
import {
  autocompleteShopAdmin,
  configureShopAdminGroup,
  executeShopAdmin,
} from "./shopAdmin.js";

const ShopPerPage = 4;
export const BuyPrefix = "economy:buy" as const;

function ownedRoles(interaction: { member: unknown }): Set<string> {
  const member = interaction.member as GuildMember | null;
  const roles = member?.roles;
  if (!roles || !("cache" in roles)) return new Set();
  return new Set(roles.cache.keys());
}

async function stockLeft(
  services: ModuleServices,
  guildId: string,
  listing: ShopListing,
): Promise<number | null> {
  const { item } = listing;
  if (item.stock === null) return null;
  const store =
    listing.source === "global"
      ? services.data.global()
      : services.data.guild(guildId);
  const sold = (await store.get<number>(stockKey(item.id))) ?? 0;
  return Math.max(0, item.stock - sold);
}

function priceLine(item: ShopItem, symbol: string): string {
  const price = effectivePrice(item);
  if (onSale(item)) {
    return `~~${formatMoney(symbol, item.price)}~~ **${formatMoney(symbol, price)}**`;
  }
  return `**${formatMoney(symbol, price)}**`;
}

function detailLines(
  item: ShopItem,
  source: ShopListing["source"],
  options: {
    owned: boolean;
    stock: number | null;
    now: number;
  },
): string[] {
  const lines: string[] = [];
  if (item.type === "role") {
    lines.push(
      options.owned ? `Owned · <@&${item.roleId}>` : `<@&${item.roleId}>`,
    );
  } else {
    lines.push("Perk");
  }
  if (item.durationDays > 0) {
    lines.push(item.durationDays === 1 ? "1 day" : `${item.durationDays} days`);
  } else {
    lines.push("Permanent");
  }
  if (options.stock !== null) {
    lines.push(options.stock > 0 ? `${options.stock} left` : "Sold out");
  }
  if (item.perUserLimit > 0) {
    lines.push(
      item.perUserLimit === 1
        ? "Limit 1 per member"
        : `Limit ${item.perUserLimit} per member`,
    );
  }
  if (source === "global") lines.push("Global item");
  if (
    onSale(item) &&
    item.saleEndsAt !== null &&
    item.saleEndsAt > options.now
  ) {
    lines.push(`Sale ends <t:${Math.floor(item.saleEndsAt / 1000)}:R>`);
  }
  return lines;
}

function itemRow(
  listing: ShopListing,
  symbol: string,
  owned: boolean,
  stock: number | null,
): { label: string; value: string } {
  const { item } = listing;
  const details = clipText(item.description, 120);
  const meta = detailLines(item, listing.source, {
    owned,
    stock,
    now: Date.now(),
  }).join(" · ");
  return {
    label: clipText(item.name, 80),
    value: [priceLine(item, symbol), details, meta ? `-# ${meta}` : ""]
      .filter(Boolean)
      .join(" · "),
  };
}

function availableListings(
  services: ModuleServices,
  listings: readonly ShopListing[],
): ShopListing[] {
  return listings.filter(
    (listing) =>
      listing.item.type === "role" ||
      Boolean(services.shop?.get(listing.item.perkKey)),
  );
}

async function executeShopBrowse(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const requestedPage = interaction.options.getInteger("page") ?? 1;
    const { config, listings } = await getShopListings(services, guild.id);
    const symbol = config.currencySymbol;
    const visible = availableListings(services, listings);
    const totalPages = Math.max(1, Math.ceil(visible.length / ShopPerPage));
    const page = Math.min(Math.max(1, requestedPage), totalPages);
    const paginated = visible.slice(
      (page - 1) * ShopPerPage,
      page * ShopPerPage,
    );

    if (paginated.length === 0) {
      await interaction.editReply(
        makeEmptyCard(
          "Shop is empty",
          "No items are on sale in this server.",
          "An administrator can add items with `/shop admin add`.",
        ),
      );
      return;
    }

    const owned = ownedRoles(interaction);
    const stocks = await Promise.all(
      paginated.map((listing) => stockLeft(services, guild.id, listing)),
    );
    const rows = paginated.map((listing, index) =>
      itemRow(
        listing,
        symbol,
        listing.item.type === "role" && owned.has(listing.item.roleId),
        stocks[index] ?? null,
      ),
    );

    const sections: CardSection[] = [{ label: "Items", rows }];
    const options = {
      subtitle: `${guild.name} · ${config.currencyName}`,
      thumbnailUrl: guild.iconURL({ size: 256, extension: "png" }) ?? undefined,
      footer: formatPageFooter(page - 1, totalPages, visible.length),
    };

    const shopItems: ShopItemData[] = paginated.map((listing, index) => {
      const stock = stocks[index] ?? null;
      return {
        id: listing.item.id,
        name: listing.item.name,
        description: listing.item.description,
        price: effectivePrice(listing.item),
        type: listing.item.type,
        ...(listing.item.type === "role"
          ? { roleId: listing.item.roleId }
          : {}),
        source: listing.source,
        durationDays: listing.item.durationDays,
        stockLeft: stock,
        soldOut: stock !== null && stock <= 0,
      };
    });

    const cardData: ShopCardData = {
      guildName: guild.name,
      guildIconUrl: guild.iconURL({ size: 256, extension: "png" }),
      currencyName: config.currencyName,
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
      await interaction.editReply({
        ...mediaCard("Shop", sections, rendered.reference, [], options),
        files: [renderAttachment(rendered)],
      });
      return;
    }

    await interaction.editReply(makeCard("info", "Shop", sections, options));
}

function purchaseSections(
  listing: ShopListing,
  symbol: string,
  balance: bigint,
  expiresAt: number | null,
): CardSection[] {
  const { item } = listing;
  const rows: { label: string; value: string }[] = [
    {
      label: "Item",
      value: item.type === "role" ? `<@&${item.roleId}>` : `${item.name} perk`,
    },
    { label: "Price", value: priceLine(item, symbol) },
    { label: "Wallet", value: formatMoney(symbol, balance) },
  ];
  if (item.durationDays > 0) {
    rows.push({
      label: "Lasts",
      value: item.durationDays === 1 ? "1 day" : `${item.durationDays} days`,
    });
  }
  if (expiresAt !== null) {
    rows.push({
      label: "Expires",
      value: `<t:${Math.floor(expiresAt / 1000)}:R>`,
    });
  }
  return [{ label: "Purchase", rows }];
}

function purchaseFailureCard(
  result: Extract<PurchaseResult, { ok: false }>,
  listing: ShopListing,
  symbol: string,
  wallet: bigint,
): CardReply {
  const { item } = listing;
  const price = BigInt(effectivePrice(item));
  switch (result.reason) {
    case "role_missing":
      return makeErrorCard(
        "Role unavailable",
        "The role for this item no longer exists. Ask an administrator to fix or remove it with `/shop admin`.",
      );
    case "unmanageable":
      return makeErrorCard("Purchase unavailable", [
        {
          rows: [
            result.detail ?? "I cannot grant this role.",
            "**Next**: Move my highest role above the item role, then run `/shop buy` again.",
          ],
        },
      ]);
    case "already_owned":
      return makeInfoCard(
        "Already owned",
        "You already have this role, so nothing was charged. Pick another item with `/shop browse`.",
      );
    case "out_of_stock":
      return makeErrorCard(
        "Sold out",
        "This item has no stock left. Nothing was charged. Ask an administrator to restock it with `/shop admin`.",
      );
    case "limit_reached":
      return makeErrorCard(
        "Purchase limit reached",
        `You already bought this item the maximum number of times (${item.perUserLimit}). Nothing was charged.`,
      );
    case "perk_unavailable":
      return makeErrorCard(
        "Item unavailable",
        "The feature behind this item is turned off on this server. Nothing was charged. Ask an administrator to enable it or remove the item.",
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
            "**Next**: Earn more with `/earn work` or `/earn daily`, then run `/shop buy` again.",
          ],
        },
      ]);
    }
    case "refund_failed":
      return makeErrorCard(
        "Purchase incomplete",
        "I could not deliver the item and the refund did not complete. Run `/shop buy` with the same item to finish or refund it. Do not buy a different item first.",
      );
    case "delivery_failed":
      return makeErrorCard("Purchase failed", [
        {
          rows: [
            result.detail ?? "I could not deliver the item.",
            "The charge was refunded, so nothing was lost. Run `/shop buy` again once the item is fixed.",
          ],
        },
      ]);
    default:
      return makeErrorCard(
        "Purchase failed",
        "The purchase did not complete. Run `/shop buy` again to retry; if it keeps failing, ask an administrator to check my role permissions.",
      );
  }
}

async function renderPurchaseResult(
  services: ModuleServices,
  guild: Guild,
  userId: string,
  listing: ShopListing,
  symbol: string,
  result: PurchaseResult,
): Promise<CardReply> {
  if (result.ok) {
    return makeSuccessCard(
      "Purchase complete",
      purchaseSections(listing, symbol, result.balance, result.expiresAt),
      {
        footer:
          listing.item.type === "role"
            ? "The role is on your account now."
            : "The perk is active now.",
      },
    );
  }
  const balance = await services.db.economy
    .getBalance(guild.id, userId)
    .catch(() => null);
  return purchaseFailureCard(result, listing, symbol, balance?.balance ?? 0n);
}

async function executeShopBuy(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
    const guild = await requireGuild(interaction);
    if (!guild) return;

    const itemId = interaction.options.getString("item", true);
    const guildId = guild.id;
    const userId = interaction.user.id;
    const { config, listings } = await getShopListings(services, guildId);
    const symbol = config.currencySymbol;
    const listing = listings.find((entry) => entry.item.id === itemId);

    if (!listing) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Item not found",
            "That item is not in the shop. Run `/shop browse` to see what is on sale.",
          ),
        ),
      );
      return;
    }
    if (
      listing.item.type === "perk" &&
      !services.shop?.get(listing.item.perkKey)
    ) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Item unavailable",
            "The feature behind this item is turned off on this server, so it cannot be bought right now.",
          ),
        ),
      );
      return;
    }

    const user = await getOrCreateUser(services, guildId, userId, config);
    const price = BigInt(effectivePrice(listing.item));
    const after = user.balance - price;
    const stock = await stockLeft(services, guildId, listing);
    const rows: { label: string; value: string }[] = [
      {
        label: "What you get",
        value:
          listing.item.type === "role"
            ? `<@&${listing.item.roleId}>`
            : `${listing.item.name} perk`,
      },
      { label: "Price", value: priceLine(listing.item, symbol) },
      { label: "Wallet", value: formatMoney(symbol, user.balance) },
      {
        label: "After purchase",
        value:
          after >= 0n
            ? formatMoney(symbol, after)
            : `Short by ${formatMoney(symbol, -after)}`,
      },
    ];
    if (listing.item.durationDays > 0) {
      rows.push({
        label: "Lasts",
        value:
          listing.item.durationDays === 1
            ? "1 day"
            : `${listing.item.durationDays} days`,
      });
    }
    if (stock !== null) {
      rows.push({
        label: "Stock",
        value: stock > 0 ? `${stock} left` : "Sold out",
      });
    }
    if (listing.item.perUserLimit > 0) {
      rows.push({
        label: "Limit",
        value:
          listing.item.perUserLimit === 1
            ? "1 per member"
            : `${listing.item.perUserLimit} per member`,
      });
    }
    if (listing.item.description) {
      rows.push({
        label: "Details",
        value: clipText(listing.item.description, 200),
      });
    }

    await interaction.reply(
      ephemeralCard(
        confirmCard(`Buy ${clipText(listing.item.name, 60)}`, [{ rows }], {
          confirmId: `${BuyPrefix}:confirm:${interaction.user.id}:${listing.item.id}`,
          cancelId: `${BuyPrefix}:cancel:${interaction.user.id}`,
          confirmLabel: clipText(`Buy for ${formatMoney(symbol, price)}`, 80),
          footer: `Nothing is charged until you confirm. Item ${listing.item.id}`,
        }),
      ),
    );
}

async function autocompleteShopBuy(
  interaction: AutocompleteInteraction,
  services: ModuleServices,
): Promise<void> {
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.respond([]);
      return;
    }

    const focused = interaction.options.getFocused().toLowerCase();
    const { config, listings } = await getShopListings(services, guildId);
    const choices = availableListings(services, listings)
      .filter((listing) => listing.item.name.toLowerCase().includes(focused))
      .slice(0, 25)
      .map((listing) => ({
        name: `${listing.item.name} (${config.currencySymbol} ${effectivePrice(listing.item)})`,
        value: listing.item.id,
      }));

    await interaction.respond(choices);
}

export const shopDef: CommandDefinition = {
  guildOnly: true,
  data: new SlashCommandBuilder()
    .setName("shop")
    .setDescription("Browse, buy from, and manage the server shop")
    .addSubcommand((sub) =>
      sub
        .setName("browse")
        .setDescription("View the server shop")
        .addIntegerOption((option) =>
          option
            .setName("page")
            .setDescription("Page number")
            .setMinValue(1)
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("buy")
        .setDescription("Buy an item from the shop")
        .addStringOption((option) =>
          option
            .setName("item")
            .setDescription("Item to buy")
            .setRequired(true)
            .setAutocomplete(true),
        ),
    )
    .addSubcommandGroup((group) => configureShopAdminGroup(group)),
  async execute(interaction, services) {
    const group = interaction.options.getSubcommandGroup(false);
    if (group === "admin") {
      const guild = await requireGuild(interaction);
      if (!guild) return;

      const allowed = await hasAdminAccess(
        services,
        permitActorFromInteraction(interaction),
        { memberPermissions: interaction.memberPermissions ?? null },
      );
      if (!allowed) {
        await interaction.reply(
          ephemeralCard(
            makeErrorCard(
              "Missing Permissions",
              "You need **Manage Server** or an admin permit to use that command.",
            ),
          ),
        );
        return;
      }
      await executeShopAdmin(interaction, services);
      return;
    }

    switch (interaction.options.getSubcommand()) {
      case "browse":
        await executeShopBrowse(interaction, services);
        return;
      case "buy":
        await executeShopBuy(interaction, services);
        return;
      default:
        return;
    }
  },
  async autocomplete(interaction, services) {
    const group = interaction.options.getSubcommandGroup(false);
    if (group === "admin") {
      await autocompleteShopAdmin(interaction, services);
      return;
    }
    if (interaction.options.getSubcommand(false) === "buy") {
      await autocompleteShopBuy(interaction, services);
      return;
    }
    await interaction.respond([]);
  },
};

async function handleBuyConfirm(
  interaction: ButtonInteraction,
  services: ModuleServices,
  itemId: string,
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) return;
  try {
    await interaction.deferUpdate();
  } catch {
    return;
  }

  const { config, listings } = await getShopListings(services, guild.id);
  const listing = listings.find((entry) => entry.item.id === itemId);
  if (!listing) {
    await interaction
      .editReply(
        cardCreateOptions(
          makeErrorCard(
            "Item unavailable",
            "That item was removed from the shop. Run `/shop browse` to see what is on sale.",
          ),
        ) as never,
      )
      .catch(() => undefined);
    return;
  }

  try {
    const result = await purchaseShopItem(
      services,
      guild,
      interaction.user.id,
      listing,
      BigInt(Math.max(0, Math.trunc(config.startingBalance))),
    );
    const card = await renderPurchaseResult(
      services,
      guild,
      interaction.user.id,
      listing,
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
            "The purchase could not be completed. No money was taken. Run `/shop buy` again; if it keeps failing, ask an administrator to check my role permissions.",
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
    if (interaction.customId.startsWith(`${BuyPrefix}:cancel`)) {
      const ownerId = interaction.customId.slice(`${BuyPrefix}:cancel:`.length);
      if (ownerId && isSnowflake(ownerId) && interaction.user.id !== ownerId) {
        await interaction
          .reply(
            ephemeralCard(
              makeErrorCard(
                "Not your confirmation",
                "This purchase confirmation belongs to another member.",
              ),
            ),
          )
          .catch(() => undefined);
        return;
      }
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
    const rest = interaction.customId.slice(`${BuyPrefix}:confirm:`.length);
    const sep = rest.indexOf(":");
    const maybeOwner = sep > 0 ? rest.slice(0, sep) : null;
    if (maybeOwner && isSnowflake(maybeOwner)) {
      if (interaction.user.id !== maybeOwner) {
        await interaction
          .reply(
            ephemeralCard(
              makeErrorCard(
                "Not your confirmation",
                "This purchase confirmation belongs to another member.",
              ),
            ),
          )
          .catch(() => undefined);
        return;
      }
      await handleBuyConfirm(interaction, services, rest.slice(sep + 1));
      return;
    }
    await handleBuyConfirm(interaction, services, rest);
  },
};

export type { ShopItem };
