import {
  type ModuleServices,
  resolveManageableRole,
} from "@lumi/module-kit";
import { isBotOwner } from "@lumi/permits";
import {
  ephemeralCard,
  formatPageFooter,
  makeCard,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
} from "@lumi/ui";
import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  SlashCommandSubcommandBuilder,
  SlashCommandSubcommandGroupBuilder,
} from "discord.js";
import { clipText } from "../../../shared/markdown.js";
import {
  createShopItem,
  effectivePrice,
  getEconomyConfig,
  getGlobalShopItems,
  getShopListings,
  onSale,
  removeShopItem,
  type ShopItem,
  type ShopItemDraft,
  type ShopItemPatch,
  type ShopPerkItem,
  saveEconomyConfig,
  saveGlobalShopItems,
  updateShopItem,
} from "../config.js";
import { formatMoney } from "../format.js";

type ShopScope = "guild" | "global";

const PerPage = 8;
const HourMs = 60 * 60 * 1000;

function scopeOf(interaction: ChatInputCommandInteraction): ShopScope {
  return interaction.options.getString("scope") === "global"
    ? "global"
    : "guild";
}

function withScope(
  command: SlashCommandSubcommandBuilder,
  choices: readonly { name: string; value: string }[],
): SlashCommandSubcommandBuilder {
  return command.addStringOption((option) =>
    option
      .setName("scope")
      .setDescription("Which shop this item belongs to")
      .addChoices(...choices)
      .setRequired(false),
  );
}

function withDuration(
  command: SlashCommandSubcommandBuilder,
): SlashCommandSubcommandBuilder {
  return command.addIntegerOption((option) =>
    option
      .setName("duration_days")
      .setDescription("How many days the item lasts (0 = permanent)")
      .setMinValue(0)
      .setMaxValue(3650)
      .setRequired(false),
  );
}

function withLimits(
  command: SlashCommandSubcommandBuilder,
): SlashCommandSubcommandBuilder {
  return command
    .addIntegerOption((option) =>
      option
        .setName("stock")
        .setDescription("How many can be sold (0 = unlimited)")
        .setMinValue(0)
        .setMaxValue(1_000_000)
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName("per_user_limit")
        .setDescription("How many one member can buy (0 = unlimited)")
        .setMinValue(0)
        .setMaxValue(10_000)
        .setRequired(false),
    );
}

function withSale(
  command: SlashCommandSubcommandBuilder,
): SlashCommandSubcommandBuilder {
  return command
    .addIntegerOption((option) =>
      option
        .setName("sale_price")
        .setDescription("Discounted price (0 = no sale)")
        .setMinValue(0)
        .setMaxValue(1_000_000_000)
        .setRequired(false),
    )
    .addIntegerOption((option) =>
      option
        .setName("sale_hours")
        .setDescription("Hours until the sale ends (0 = no end)")
        .setMinValue(0)
        .setMaxValue(8760)
        .setRequired(false),
    );
}

function withTarget(
  command: SlashCommandSubcommandBuilder,
): SlashCommandSubcommandBuilder {
  return command
    .addRoleOption((option) =>
      option
        .setName("role")
        .setDescription("Role to grant (role items)")
        .setRequired(false),
    )
    .addStringOption((option) =>
      option
        .setName("perk")
        .setDescription("Perk to deliver (perk items)")
        .setAutocomplete(true)
        .setRequired(false),
    );
}

function withAllOptions(
  command: SlashCommandSubcommandBuilder,
  globalChoices: boolean,
): SlashCommandSubcommandBuilder {
  return withSale(
    withLimits(
      withDuration(
        withTarget(
          withScope(
            command,
            globalChoices
              ? [
                  { name: "This server", value: "guild" },
                  { name: "All servers (bot owners)", value: "global" },
                ]
              : [{ name: "This server", value: "guild" }],
          ),
        ),
      ),
    ),
  );
}

function priceFrom(
  interaction: ChatInputCommandInteraction,
): number | undefined {
  const price = interaction.options.getInteger("price");
  return price === null ? undefined : price;
}

function salePriceFrom(
  interaction: ChatInputCommandInteraction,
): number | null | undefined {
  const value = interaction.options.getInteger("sale_price");
  if (value === null) return undefined;
  return value <= 0 ? null : value;
}

function saleEndsAtFrom(
  interaction: ChatInputCommandInteraction,
): number | null | undefined {
  const hours = interaction.options.getInteger("sale_hours");
  if (hours === null) return undefined;
  return hours <= 0 ? null : Date.now() + hours * HourMs;
}

function stockFrom(
  interaction: ChatInputCommandInteraction,
): number | null | undefined {
  const value = interaction.options.getInteger("stock");
  if (value === null) return undefined;
  return value <= 0 ? null : value;
}

async function loadScope(
  services: ModuleServices,
  guildId: string,
  scope: ShopScope,
): Promise<ShopItem[]> {
  if (scope === "global") return getGlobalShopItems(services);
  return (await getEconomyConfig(services, guildId)).shopItems;
}

async function saveScope(
  services: ModuleServices,
  guildId: string,
  scope: ShopScope,
  items: readonly ShopItem[],
): Promise<void> {
  if (scope === "global") {
    await saveGlobalShopItems(
      services,
      items.filter((item): item is ShopPerkItem => item.type === "perk"),
    );
    return;
  }
  const config = await getEconomyConfig(services, guildId);
  await saveEconomyConfig(services, guildId, {
    ...config,
    shopItems: [...items],
  });
}

function draftFromAdd(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): { draft?: ShopItemDraft; error?: string } {
  const kind = interaction.options.getString("kind") ?? "role";
  const durationDays = interaction.options.getInteger("duration_days") ?? 0;
  const stock = stockFrom(interaction) ?? null;
  const perUserLimit = interaction.options.getInteger("per_user_limit") ?? 0;
  const salePrice = salePriceFrom(interaction) ?? null;
  const saleEndsAt = saleEndsAtFrom(interaction) ?? null;
  const description = interaction.options.getString("description") ?? "";

  if (kind === "perk") {
    const perkKey = interaction.options.getString("perk");
    if (!perkKey) return { error: "Pick a perk to sell." };
    const perk = services.shop?.get(perkKey);
    if (!perk) return { error: "That perk is not available right now." };
    const price = priceFrom(interaction) ?? perk.defaultPrice;
    if (price === undefined) return { error: "This perk needs a price." };
    return {
      draft: {
        type: "perk",
        name: interaction.options.getString("name") ?? perk.name,
        description: description || perk.description,
        price,
        durationDays: durationDays || perk.defaultDurationDays || 0,
        stock,
        perUserLimit,
        salePrice,
        saleEndsAt,
        perkKey,
        quantity: 1,
      },
    };
  }

  const role = interaction.options.getRole("role");
  if (!role) return { error: "Pick a role to sell." };
  const price = priceFrom(interaction);
  if (price === undefined) return { error: "Set a price for the role." };
  return {
    draft: {
      type: "role",
      name: interaction.options.getString("name") ?? role.name,
      description,
      price,
      durationDays,
      stock,
      perUserLimit,
      salePrice,
      saleEndsAt,
      roleId: role.id,
    },
  };
}

function validateDraft(draft: ShopItemDraft): string | null {
  if (draft.price < 1) return "The price must be at least 1.";
  if (draft.salePrice !== null && draft.salePrice >= draft.price) {
    return "The sale price must be lower than the normal price.";
  }
  if (draft.durationDays < 0) return "Duration cannot be negative.";
  if (draft.perUserLimit < 0) return "The purchase limit cannot be negative.";
  if (draft.type === "role" && !draft.roleId) return "Pick a role.";
  if (draft.type === "perk" && !draft.perkKey) return "Pick a perk.";
  return null;
}

async function requireManageableRole(
  guild: NonNullable<ChatInputCommandInteraction["guild"]>,
  roleId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const role = await resolveManageableRole(guild, roleId);
  if (!role.ok) return { ok: false, reason: role.reason };
  if (role.role.managed) {
    return {
      ok: false,
      reason: "That role belongs to an integration, so I cannot grant it.",
    };
  }
  return { ok: true };
}

async function addItem(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const scope = scopeOf(interaction);
  const global = scope === "global";
  if (global && !isBotOwner(interaction.user.id)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Bot owners only",
          "Only bot owners can add items that appear in every server.",
        ),
      ),
    );
    return;
  }
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Server only", "Add server items inside a server."),
      ),
    );
    return;
  }
  if (global && (interaction.options.getString("kind") ?? "role") === "role") {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Perks only",
          "Global items must be perks. Roles exist inside one server, so add role items per server.",
        ),
      ),
    );
    return;
  }

  const { draft, error } = draftFromAdd(interaction, services);
  if (!draft) {
    await interaction.reply(
      ephemeralCard(makeErrorCard("Could not add the item", error ?? "")),
    );
    return;
  }
  if (draft.type === "role" && draft.roleId) {
    const manageable = await requireManageableRole(guild, draft.roleId);
    if (!manageable.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Role not manageable",
            `${manageable.reason} Move my highest role above it, then add the item again.`,
          ),
        ),
      );
      return;
    }
  }
  const validation = validateDraft(draft);
  if (validation) {
    await interaction.reply(
      ephemeralCard(makeErrorCard("Could not add the item", validation)),
    );
    return;
  }

  const { listings } = await getShopListings(services, guild.id);
  const target = await loadScope(services, guild.id, scope);
  if (
    draft.type === "role" &&
    target.some((item) => item.type === "role" && item.roleId === draft.roleId)
  ) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Role already listed",
          "An item for that role already exists. Edit it instead of adding a second one.",
        ),
      ),
    );
    return;
  }

  let item = createShopItem(
    listings.map((entry) => entry.item),
    draft,
  );
  if (global) item = { ...item, id: `global:${item.id}` };
  await saveScope(services, guild.id, scope, [...target, item]);

  const symbol = (await getEconomyConfig(services, guild.id)).currencySymbol;
  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(
        "Item added",
        [
          {
            rows: [
              { label: "Item", value: `**${item.name}**` },
              {
                label: "Price",
                value: formatMoney(symbol, effectivePrice(item)),
              },
              {
                label: "Where",
                value: global ? "Every server" : "This server",
              },
              { label: "ID", value: `\`${item.id}\`` },
            ],
          },
        ],
        {
          subtitle: global
            ? "Bot owners manage global items. Servers see them in `/shop browse`."
            : "Members see it in `/shop browse` now.",
        },
      ),
    ),
  );
}

async function listItems(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const scope = interaction.options.getString("scope");
  const guild = interaction.guild;
  if (scope === "global" && !isBotOwner(interaction.user.id)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Bot owners only",
          "Only bot owners can list items that appear in every server.",
        ),
      ),
    );
    return;
  }
  if (!guild && scope !== "global") {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Server only", "List server items inside a server."),
      ),
    );
    return;
  }

  const includeGlobal = scope !== "guild";
  const includeGuild = scope !== "global" && guild !== null;
  const guildItems = includeGuild
    ? (await getEconomyConfig(services, guild.id)).shopItems
    : [];
  const globalItems = includeGlobal ? await getGlobalShopItems(services) : [];
  const rows = [
    ...guildItems.map((item) => ({ item, source: "This server" })),
    ...globalItems.map((item) => ({ item, source: "Every server" })),
  ];

  if (rows.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeInfoCard(
          "Shop items",
          "No items are listed. Add one with `/shop admin add`.",
        ),
      ),
    );
    return;
  }

  const symbol = guild
    ? (await getEconomyConfig(services, guild.id)).currencySymbol
    : "💰";
  const page = Math.max(1, interaction.options.getInteger("page") ?? 1);
  const totalPages = Math.max(1, Math.ceil(rows.length / PerPage));
  const current = Math.min(page, totalPages);
  const visible = rows.slice((current - 1) * PerPage, current * PerPage);
  const lines = visible.map(({ item, source }) => {
    const sale = onSale(item)
      ? ` · sale ${formatMoney(symbol, effectivePrice(item))}`
      : "";
    const kind =
      item.type === "role" ? `<@&${item.roleId}>` : `perk ${item.perkKey}`;
    const duration =
      item.durationDays > 0
        ? item.durationDays === 1
          ? "1 day"
          : `${item.durationDays} days`
        : "permanent";
    const stock = item.stock === null ? "unlimited" : `${item.stock} stock`;
    const limit =
      item.perUserLimit > 0 ? `limit ${item.perUserLimit}` : "no limit";
    return `**${item.name}** · ${formatMoney(symbol, item.price)}${sale} · ${source}\n-# ${kind} · ${duration} · ${stock} · ${limit} · id \`${item.id}\``;
  });

  await interaction.reply(
    ephemeralCard(
      makeCard("info", "Shop items", [{ label: "Items", rows: lines }], {
        subtitle: `${rows.length} items`,
        footer: formatPageFooter(current - 1, totalPages, rows.length),
      }),
    ),
  );
}

async function editItem(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const scope = scopeOf(interaction);
  if (scope === "global" && !isBotOwner(interaction.user.id)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Bot owners only",
          "Only bot owners can edit items that appear in every server.",
        ),
      ),
    );
    return;
  }
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Server only", "Edit server items inside a server."),
      ),
    );
    return;
  }

  const id = interaction.options.getString("item", true);
  const target = await loadScope(services, guild.id, scope);
  const existing = target.find((item) => item.id === id);
  if (!existing) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Item not found",
          "Pick an item from the autocomplete list.",
        ),
      ),
    );
    return;
  }

  const patch: ShopItemPatch = {};
  const name = interaction.options.getString("name");
  if (name !== null) patch.name = name;
  const description = interaction.options.getString("description");
  if (description !== null) patch.description = description;
  const price = priceFrom(interaction);
  if (price !== undefined) patch.price = price;
  const duration = interaction.options.getInteger("duration_days");
  if (duration !== null) patch.durationDays = duration;
  const stock = stockFrom(interaction);
  if (stock !== undefined) patch.stock = stock;
  const limit = interaction.options.getInteger("per_user_limit");
  if (limit !== null) patch.perUserLimit = limit;
  const salePrice = salePriceFrom(interaction);
  if (salePrice !== undefined) patch.salePrice = salePrice;
  const saleEndsAt = saleEndsAtFrom(interaction);
  if (saleEndsAt !== undefined) patch.saleEndsAt = saleEndsAt;

  const role = interaction.options.getRole("role");
  if (role) {
    if (existing.type !== "role") {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Wrong item kind",
            "This is a perk item. Edit the perk instead of the role.",
          ),
        ),
      );
      return;
    }
    if (
      target.some(
        (item) =>
          item.id !== id && item.type === "role" && item.roleId === role.id,
      )
    ) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Role already listed",
            "Another item already sells that role. Edit that item instead.",
          ),
        ),
      );
      return;
    }
    const manageable = await requireManageableRole(guild, role.id);
    if (!manageable.ok) {
      await interaction.reply(
        ephemeralCard(makeErrorCard("Role not manageable", manageable.reason)),
      );
      return;
    }
    patch.roleId = role.id;
  }
  const perkKey = interaction.options.getString("perk");
  if (perkKey) {
    if (existing.type !== "perk") {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard(
            "Wrong item kind",
            "This is a role item. Edit the role instead of the perk.",
          ),
        ),
      );
      return;
    }
    if (!services.shop?.get(perkKey)) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Perk unavailable", "That perk is not registered."),
        ),
      );
      return;
    }
    patch.perkKey = perkKey;
  }

  if (Object.keys(patch).length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Nothing to change",
          "Set at least one value to edit the item.",
        ),
      ),
    );
    return;
  }

  const nextPrice = patch.price ?? existing.price;
  const nextSale =
    patch.salePrice === undefined ? existing.salePrice : patch.salePrice;
  if (nextPrice < 1) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Invalid price", "The price must be at least 1."),
      ),
    );
    return;
  }
  if (nextSale !== null && nextSale >= nextPrice) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Invalid sale",
          "The sale price must be lower than the normal price.",
        ),
      ),
    );
    return;
  }

  const next = updateShopItem(target, id, patch);
  await saveScope(services, guild.id, scope, next);
  const updated = next.find((item) => item.id === id);
  const symbol = (await getEconomyConfig(services, guild.id)).currencySymbol;
  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(
        "Item updated",
        [
          {
            rows: [
              { label: "Item", value: `**${updated?.name ?? existing.name}**` },
              {
                label: "Price",
                value: formatMoney(symbol, updated?.price ?? existing.price),
              },
            ],
          },
        ],
        { footer: `Item ${id}` },
      ),
    ),
  );
}

async function removeItem(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const scope = scopeOf(interaction);
  if (scope === "global" && !isBotOwner(interaction.user.id)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Bot owners only",
          "Only bot owners can remove items that appear in every server.",
        ),
      ),
    );
    return;
  }
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Server only", "Remove server items inside a server."),
      ),
    );
    return;
  }

  const id = interaction.options.getString("item", true);
  const target = await loadScope(services, guild.id, scope);
  const { items, removed } = removeShopItem(target, id);
  if (!removed) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Item not found",
          "Pick an item from the autocomplete list.",
        ),
      ),
    );
    return;
  }
  await saveScope(services, guild.id, scope, items);
  await interaction.reply(
    ephemeralCard(
      makeSuccessCard(
        "Item removed",
        `**${removed.name}** is no longer sold. Members who already bought it keep what they paid for.`,
      ),
    ),
  );
}

export function configureShopAdminGroup(
  group: SlashCommandSubcommandGroupBuilder,
): SlashCommandSubcommandGroupBuilder {
  return group
    .setName("admin")
    .setDescription("Create and manage shop items")
    .addSubcommand((command) =>
      withAllOptions(
        command
          .setName("add")
          .setDescription("Add a role or perk to the shop")
          .addStringOption((option) =>
            option
              .setName("kind")
              .setDescription("What the item delivers")
              .addChoices(
                { name: "Role", value: "role" },
                { name: "Perk", value: "perk" },
              )
              .setRequired(true),
          )
          .addStringOption((option) =>
            option
              .setName("name")
              .setDescription("Name shown in the shop")
              .setMaxLength(80)
              .setRequired(false),
          )
          .addStringOption((option) =>
            option
              .setName("description")
              .setDescription("Short description shown in the shop")
              .setMaxLength(300)
              .setRequired(false),
          )
          .addIntegerOption((option) =>
            option
              .setName("price")
              .setDescription("Price in server currency")
              .setMinValue(1)
              .setMaxValue(1_000_000_000)
              .setRequired(false),
          ),
        true,
      ),
    )
    .addSubcommand((command) =>
      withAllOptions(
        command
          .setName("edit")
          .setDescription("Change an existing shop item")
          .addStringOption((option) =>
            option
              .setName("item")
              .setDescription("Item to edit")
              .setAutocomplete(true)
              .setRequired(true),
          )
          .addStringOption((option) =>
            option
              .setName("name")
              .setDescription("New name")
              .setMaxLength(80)
              .setRequired(false),
          )
          .addStringOption((option) =>
            option
              .setName("description")
              .setDescription("New description")
              .setMaxLength(300)
              .setRequired(false),
          )
          .addIntegerOption((option) =>
            option
              .setName("price")
              .setDescription("New price")
              .setMinValue(1)
              .setMaxValue(1_000_000_000)
              .setRequired(false),
          ),
        true,
      ),
    )
    .addSubcommand((command) =>
      withScope(
        command
          .setName("remove")
          .setDescription("Remove an item from the shop")
          .addStringOption((option) =>
            option
              .setName("item")
              .setDescription("Item to remove")
              .setAutocomplete(true)
              .setRequired(true),
          ),
        [
          { name: "This server", value: "guild" },
          { name: "All servers (bot owners)", value: "global" },
        ],
      ),
    )
    .addSubcommand((command) =>
      withScope(
        command
          .setName("list")
          .setDescription("List shop items")
          .addIntegerOption((option) =>
            option
              .setName("page")
              .setDescription("Page number")
              .setMinValue(1)
              .setRequired(false),
          ),
        [
          { name: "Everything", value: "all" },
          { name: "This server", value: "guild" },
          { name: "All servers (bot owners)", value: "global" },
        ],
      ),
    )
    .addSubcommand((command) =>
      command
        .setName("perks")
        .setDescription("List perks that modules can deliver"),
    );
}

export async function executeShopAdmin(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  switch (interaction.options.getSubcommand()) {
    case "add":
      await addItem(interaction, services);
      return;
    case "edit":
      await editItem(interaction, services);
      return;
    case "remove":
      await removeItem(interaction, services);
      return;
    case "list":
      await listItems(interaction, services);
      return;
    case "perks":
      await listPerks(interaction, services);
      return;
    default:
      return;
  }
}

export async function autocompleteShopAdmin(
  interaction: AutocompleteInteraction,
  services: ModuleServices,
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.respond([]);
    return;
  }
  const focused = interaction.options.getFocused(true);
  if (focused.name === "perk") {
    const query = String(focused.value ?? "").toLowerCase();
    await interaction.respond(
      (services.shop?.list() ?? [])
        .filter(
          (perk) =>
            perk.name.toLowerCase().includes(query) ||
            perk.key.toLowerCase().includes(query),
        )
        .slice(0, 25)
        .map((perk) => ({
          name: `${perk.name} (${perk.key})`,
          value: perk.key,
        })),
    );
    return;
  }

  const [guildItems, globalItems] = await Promise.all([
    getEconomyConfig(services, guild.id).then((config) => config.shopItems),
    getGlobalShopItems(services),
  ]);
  const scope = interaction.options.getString("scope");
  const items =
    scope === "global"
      ? globalItems
      : scope === "guild"
        ? guildItems
        : [...guildItems, ...globalItems];
  const query = String(focused.value ?? "").toLowerCase();
  await interaction.respond(
    items
      .filter((item) => item.name.toLowerCase().includes(query))
      .slice(0, 25)
      .map((item) => ({
        name: `${item.name} (${item.type === "role" ? "role" : item.perkKey})`,
        value: item.id,
      })),
  );
}

async function listPerks(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
): Promise<void> {
  const perks = services.shop?.list() ?? [];
  if (perks.length === 0) {
    await interaction.reply(
      ephemeralCard(
        makeInfoCard(
          "Perks",
          "No modules on this server offer a perk right now. Enable Leveling, Moderation, or Automod to see options.",
        ),
      ),
    );
    return;
  }
  await interaction.reply(
    ephemeralCard(
      makeCard(
        "info",
        "Perks",
        [
          {
            label: "Available perks",
            rows: perks.map(
              (perk) =>
                `**${perk.name}** · \`${perk.key}\`\n-# ${clipText(perk.description, 140)}${perk.defaultPrice ? ` · default price ${perk.defaultPrice}` : ""}${perk.defaultDurationDays ? ` · ${perk.defaultDurationDays} days` : ""}`,
            ),
          },
        ],
        { subtitle: "Add one with /shop admin add kind:Perk" },
      ),
    ),
  );
}
