import {
  type CommandDefinition,
  DefaultPrefix,
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  requireGuildId,
  TTL,
} from "@lumi/module-kit";
import {
  ephemeralCard,
  makeErrorCard,
} from "@lumi/ui";
import {
  type APIInteractionGuildMember,
  type GuildMember,
  type Message,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import {
  buildAfkMentionCard,
  buildAfkRemovalCard,
  buildAfkStatusCard,
  formatAfkDuration,
  sanitizeAfkReason,
} from "./ui.js";

function isGuildMember(
  member: GuildMember | APIInteractionGuildMember | null | undefined,
): member is GuildMember {
  return (
    member !== null &&
    member !== undefined &&
    "displayName" in member &&
    "setNickname" in member
  );
}

const AfkConfigSchema = z.object({
  nickPrefixEnabled: z.boolean().default(true),
  nickPrefix: z.string().default("[AFK] "),
  mentionReply: z.boolean().default(true),
  maxReasonLength: z.number().int().min(1).max(500).default(200),
});

type AfkConfig = z.infer<typeof AfkConfigSchema>;

const AfkConfigKey = "afk";

const afkConfigCacheKey = (guildId: string): string => `afk:config:${guildId}`;

const getAfkConfig = async (
  services: ModuleServices,
  guildId: string,
): Promise<AfkConfig> => {
  const cacheKey = afkConfigCacheKey(guildId);
  const cached = await services.db?.cache
    ?.get<AfkConfig>(cacheKey)
    .catch(() => null);
  if (cached) {
    const parsedCached = AfkConfigSchema.safeParse(cached);
    if (parsedCached.success) {
      return parsedCached.data;
    }
  }

  let stored: unknown = null;
  let readFailed = false;
  try {
    stored = await services.moduleConfig.read(guildId, AfkConfigKey);
  } catch (error) {
    readFailed = true;
    services.observability?.logger?.warn?.("afk config read failed", {
      guildId,
      error,
    });
    stored = null;
  }
  const parsed = AfkConfigSchema.safeParse(stored ?? {});
  if (parsed.success) {
    if (!readFailed) {
      await services.db?.cache
        ?.set(cacheKey, parsed.data, TTL.moduleConfig)
        .catch(() => {});
    }
    return parsed.data;
  }

  services.observability?.logger?.warn?.(
    "[afk] invalid configuration, using defaults",
    { guildId, issues: parsed.error.issues },
  );
  const defaults = AfkConfigSchema.parse({});
  if (!readFailed) {
    await services.db?.cache
      ?.set(cacheKey, defaults, TTL.moduleConfig)
      .catch(() => {});
  }
  return defaults;
};

let cachedMentionBotId: string | null = null;
let cachedMentionRegex: RegExp | null = null;

function getMentionRegex(botId: string): RegExp {
  if (cachedMentionBotId !== botId || !cachedMentionRegex) {
    cachedMentionBotId = botId;
    cachedMentionRegex = new RegExp(`^<@!?${botId}>\\s*`);
  }
  return cachedMentionRegex;
}

const RemovalCooldownMs = 2000;

const stripPrefix = (name: string, prefix: string): string =>
  prefix.length > 0 && name.startsWith(prefix)
    ? name.slice(prefix.length)
    : name;

async function resolveGuildPrefix(
  services: ModuleServices,
  guildId: string,
): Promise<string> {
  const stored = await services.config
    ?.get?.(guildId, "prefix")
    .catch(() => null);
  return typeof stored === "string" && stored.length > 0
    ? stored
    : DefaultPrefix;
}

const isAfkCommandBody = (body: string): boolean =>
  /^afk(?:\s|$)/i.test(body.trimStart());

async function isAfkPrefixCommand(
  message: Message,
  services: ModuleServices,
): Promise<boolean> {
  const content = message.content.trimStart();
  // Fast path: skip prefix lookup unless the message contains an "afk" token.
  if (!/afk(?:\s|$)/i.test(content)) return false;

  const botId = message.client?.user?.id;
  if (botId) {
    const mentionMatch = getMentionRegex(botId).exec(content);
    if (mentionMatch) {
      return isAfkCommandBody(content.slice(mentionMatch[0].length));
    }
  }

  const guildId = message.guildId;
  if (!guildId) return false;
  const prefix = await resolveGuildPrefix(services, guildId);
  return (
    content.startsWith(prefix) && isAfkCommandBody(content.slice(prefix.length))
  );
}

const afkDef: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("afk")
    .setDescription("Set yourself AFK with an optional reason")
    .addStringOption((option) =>
      option
        .setName("reason")
        .setDescription("The reason for being AFK")
        .setRequired(false)
        .setMaxLength(500),
    ),
  async execute(interaction, services) {
    const guildId = requireGuildId(interaction.guildId);
    if (!guildId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", "AFK status is tracked per server."),
        ),
      );
      return;
    }
    const config = await getAfkConfig(services, guildId);
    const rawReason = interaction.options.getString("reason") ?? "AFK";
    const reason = sanitizeAfkReason(rawReason, config.maxReasonLength);

    const isPrefix =
      "sourceMessage" in interaction && Boolean(interaction.sourceMessage);
    const [, existing] = await Promise.all([
      isPrefix
        ? services.db.utility.afk.setRemovalCooldown(
            guildId,
            interaction.user.id,
            RemovalCooldownMs,
          )
        : Promise.resolve(),
      services.db.utility.afk.findEntry(guildId, interaction.user.id),
    ]);

    const status = existing
      ? existing.reason === reason
        ? "already"
        : "updated"
      : "set";

    if (status !== "already") {
      await services.db.utility.afk.upsertEntry(
        guildId,
        interaction.user.id,
        reason,
      );
    }

    const member = interaction.member;
    const renameMember = isGuildMember(member) ? member : null;
    const shouldRename =
      (status === "set" || status === "updated") &&
      renameMember !== null &&
      renameMember.manageable &&
      config.nickPrefixEnabled &&
      !renameMember.displayName.startsWith(config.nickPrefix);

    await interaction.reply(ephemeralCard(buildAfkStatusCard(status, reason)));

    if (shouldRename && renameMember) {
      void renameMember
        .setNickname(
          `${config.nickPrefix}${renameMember.displayName}`.slice(0, 32),
          "AFK",
        )
        .catch((error: unknown) =>
          services.observability?.logger?.warn?.(
            "failed to prefix AFK nickname",
            {
              guildId,
              userId: interaction.user.id,
              error,
            },
          ),
        );
    }
  },
};

const onMessageListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;
    if (await isAfkPrefixCommand(message, services)) return;

    const guildId = message.guildId;
    const config = await getAfkConfig(services, guildId);

    const mentioned = config.mentionReply
      ? [...message.mentions.users.values()].filter(
          (user) => !user.bot && user.id !== message.author.id,
        )
      : [];
    const userIds = [message.author.id, ...mentioned.map((user) => user.id)];
    const entries = await services.db.utility.afk.listEntries(
      guildId,
      userIds,
    );
    const byUser = new Map<string, { reason: string; createdAt: Date }>(
      entries.map(
        (entry: { userId: string; reason: string; createdAt: Date }) => [
          entry.userId,
          entry,
        ],
      ),
    );
    const authorAfk = byUser.get(message.author.id);

    if (
      authorAfk &&
      !(await services.db.utility.afk.isRemovalCooldown(
        guildId,
        message.author.id,
      ))
    ) {
      try {
        await services.db.utility.afk.deleteEntry(
          guildId,
          message.author.id,
        );
      } catch (error) {
        services.observability?.logger?.warn?.("failed to clear AFK entry", {
          guildId,
          userId: message.author.id,
          error,
        });
        return;
      }

      const member = message.member;
      const duration = formatAfkDuration(
        Date.now() - new Date(authorAfk.createdAt).getTime(),
      );
      const restoreNick =
        isGuildMember(member) &&
        member.manageable &&
        config.nickPrefixEnabled &&
        member.displayName.startsWith(config.nickPrefix)
          ? member
              .setNickname(
                stripPrefix(member.displayName, config.nickPrefix) || null,
                "No longer AFK",
              )
              .catch((error: unknown) =>
                services.observability?.logger?.warn?.(
                  "failed to strip AFK nickname",
                  {
                    guildId,
                    userId: message.author.id,
                    error,
                  },
                ),
              )
          : Promise.resolve();

      await Promise.all([
        restoreNick,
        message.reply(buildAfkRemovalCard(duration)).catch(() => {}),
      ]);
    }

    if (!config.mentionReply) return;

    for (const user of mentioned) {
      const afk = byUser.get(user.id);
      if (!afk) continue;

      const target = message.guild?.members.cache.get(user.id);
      const displayName = stripPrefix(
        target?.displayName ?? user.displayName ?? user.username,
        config.nickPrefix,
      );
      const reason = sanitizeAfkReason(afk.reason, config.maxReasonLength);
      const duration = formatAfkDuration(
        Date.now() - new Date(afk.createdAt).getTime(),
      );
      await message
        .reply(buildAfkMentionCard(displayName, reason, duration))
        .catch(() => {});
      break;
    }
  },
};

const afkModule: ModuleDefinition = defineModule({
  name: "afk",
  displayName: "AFK",
  emoji: "💤",
  description: "Set AFK status with mention replies and nickname prefix",
  version: "2.0.0",
  config: AfkConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return services.db.utility.afk.findEntry(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const result = await services.db.utility.afk.deleteByUser(
        guildId,
        userId,
      );
      return { deleted: result.count };
    },
  },
  commands: [afkDef],
  listeners: [onMessageListener],
  tasks: [],
  async onUnload(services) {
    cachedMentionBotId = null;
    cachedMentionRegex = null;
    services.observability.logger.info("[afk] Module unloaded");
  },
});

export default afkModule;
