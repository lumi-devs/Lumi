import {
  type CommandDefinition,
  countMentions,
  countZalgo,
  defineModule,
  findInvites,
  findLinks,
  isHostAllowed,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  safeRegexTest,
  similarity,
  withKeyLock,
} from "@lumi/module-kit";
import {
  hasPermitAccess,
  roleIdsFrom,
} from "@lumi/permits";
import {
  cardMessage,
  ephemeralCard,
  makeErrorCard,
  makeSuccessCard,
  makeWarningCard,
  settingsCard,
} from "@lumi/ui";
import {
  type Guild,
  type GuildMember,
  type Message,
  SlashCommandBuilder,
} from "discord.js";
import { z } from "zod";
import { warnInvalidRegexPatterns } from "../../shared/regex-warnings.js";
import {
  applyResponse,
  deleteStored,
  getStoredJson,
  incrementWindow,
  isTrusted,
  LockdownCapability,
  type LockdownCapabilityApi,
  readModuleConfig,
  readSecurityBundle,
  securityCard,
  securityCounterStoreHealthy,
  securityKey,
  sendSecurityLog,
  setStoredJson,
} from "../../shared/security.js";
import { getSecurityConfig } from "../../shared/security-config.js";
import { counterStoreLabel } from "../../shared/security-ui.js";
import { countLabel, durationLabel, windowLabel } from "../../shared/ui-text.js";
import { isShopExempt, registerAutomodExemption } from "./shopPerks.js";

const ModuleName = "automod";

const AutomodConfigSchema = z.object({
  perMessage: z.number().int().min(0).max(100).default(0),
  perMention: z.number().int().min(0).max(100).default(0),
  perDuplicate: z.number().int().min(0).max(100).default(0),
  perSimilar: z.number().int().min(0).max(100).default(0),
  similarityThreshold: z.number().min(0).max(1).default(0.85),
  perZalgo: z.number().int().min(0).max(100).default(0),
  perFilterHit: z.number().int().min(0).max(100).default(10),
  perAttachment: z.number().int().min(0).max(100).default(0),
  perEmoji: z.number().int().min(0).max(100).default(0),
  perLink: z.number().int().min(0).max(100).default(0),
  webhookMultiplier: z.number().int().min(1).max(20).default(1),
  decayPerMinute: z.number().int().min(1).max(100).default(10),
  warnThreshold: z.number().int().min(0).max(1000).default(0),
  timeoutThreshold: z.number().int().min(0).max(1000).default(0),
  quarantineThreshold: z.number().int().min(0).max(1000).default(0),
  timeoutMinutes: z.number().int().min(1).max(40320).default(10),
  multiplierEnabled: z.boolean().default(false),
  multiplierBase: z.number().int().min(2).max(10).default(2),
  panicRaiderCount: z.number().int().min(0).max(100).default(0),
  panicWindowSeconds: z.number().int().min(5).max(600).default(30),
  lockdownMentionThreshold: z.number().int().min(0).max(10000).default(0),
  lockdownWindowSeconds: z.number().int().min(5).max(600).default(30),
  lockdownDurationMinutes: z.number().int().min(1).max(1440).default(10),
  terms: z.array(z.string()).default([]),
  regexRules: z.array(z.string()).default([]),
  blockInvites: z.boolean().default(false),
  inviteAllowlist: z.array(z.string()).default([]),
  blockLinks: z.boolean().default(false),
  linkAllowlist: z.array(z.string()).default([]),
  maxMentions: z.number().int().min(0).max(50).default(0),
  maxCapsPercent: z.number().int().min(0).max(100).default(0),
  capsMinLength: z.number().int().min(1).max(500).default(12),
  filterTimeoutMinutes: z.number().int().min(0).max(40320).default(0),
  logChannelId: z.string().nullable().default(null),
});

type AutomodConfig = z.infer<typeof AutomodConfigSchema>;

interface HeatState {
  heat: number;
  at: number;
}

const EmojiPattern = /<a?:\w+:\d+>|[\u{1f300}-\u{1faff}\u{2600}-\u{27bf}]/gu;

function countMessageMentions(message: Message): number {
  return countMentions(message.mentions) + (message.mentions.everyone ? 1 : 0);
}

function applyFilters(
  message: Message,
  config: AutomodConfig,
): { reasons: string[]; heat: number } {
  const content = message.content;
  const lower = content.toLowerCase();
  const reasons: string[] = [];
  const mentions = countMessageMentions(message);
  let heat = config.perMessage + config.perMention * mentions;

  for (const term of config.terms) {
    if (term.length > 0 && lower.includes(term.toLowerCase())) {
      reasons.push(`term:${term}`);
    }
  }

  for (const rule of config.regexRules) {
    if (safeRegexTest(rule, content)) reasons.push("regex");
  }

  if (config.blockInvites) {
    const blocked = findInvites(content).filter(
      (code) => !config.inviteAllowlist.includes(code),
    );
    if (blocked.length > 0) reasons.push("invite");
  }

  if (config.blockLinks) {
    const blocked = findLinks(content).filter(
      (url) => !isHostAllowed(url, config.linkAllowlist),
    );
    if (blocked.length > 0) {
      reasons.push("link");
      heat += config.perLink * blocked.length;
    }
  }

  if (config.maxMentions > 0 && mentions > config.maxMentions) {
    reasons.push("mentions");
  }

  if (config.maxCapsPercent > 0) {
    const letters = content.replace(/[^\p{L}]/gu, "");
    if (letters.length >= config.capsMinLength) {
      const caps = content.replace(/[^\p{Lu}]/gu, "").length;
      if ((caps / letters.length) * 100 >= config.maxCapsPercent) {
        reasons.push("caps");
      }
    }
  }

  const zalgo = countZalgo(content);
  if (config.perZalgo > 0 && zalgo > 5) {
    reasons.push("zalgo");
    heat += config.perZalgo;
  }

  const emoji = content.match(EmojiPattern)?.length ?? 0;
  if (config.perEmoji > 0 && emoji > 0) {
    heat += config.perEmoji * Math.min(emoji, 10);
  }

  if (config.perAttachment > 0 && message.attachments.size > 0) {
    heat += config.perAttachment * message.attachments.size;
  }

  heat += config.perFilterHit * reasons.length;
  return { reasons, heat };
}

function computeDecayedHeat(
  stored: HeatState | null | undefined,
  decayPerMinute: number,
  now = Date.now(),
): number {
  if (!stored) return 0;
  const elapsedMinutes = Math.max(0, Math.floor((now - stored.at) / 60_000));
  return Math.max(0, stored.heat - elapsedMinutes * decayPerMinute);
}

interface HeatUpdate {
  heat: number;
  previous: number;
}

async function updateHeat(
  services: ModuleServices,
  key: string,
  delta: number,
  decayPerMinute: number,
): Promise<HeatUpdate> {
  const stored = await getStoredJson<HeatState>(services, key);
  const now = Date.now();
  const previous = computeDecayedHeat(stored, decayPerMinute, now);
  const heat = previous + delta;
  await setStoredJson(services, key, { heat, at: now }, 86_400);
  return { heat, previous };
}

async function processUserHeat(
  services: ModuleServices,
  guildId: string,
  userId: string,
  content: string,
  filterHeat: number,
  panicActive: boolean,
  config: AutomodConfig,
): Promise<HeatUpdate> {
  const heatKey = securityKey("automod", "heat", guildId, userId);
  const lastKey = securityKey("automod", "last", guildId, userId);
  const lockKey = securityKey("automod", "heat-lock", guildId, userId);
  const snippet = content.slice(0, 500);

  let acquired = false;
  const locked = await withKeyLock(
    services,
    lockKey,
    async () => {
      acquired = true;
      const previous = (await services.db.cache.getString(lastKey)) ?? "";
      let heat = filterHeat;
      if (config.perDuplicate > 0 && previous && previous === snippet) {
        heat += config.perDuplicate;
      }
      if (config.perSimilar > 0 && previous) {
        const score = similarity(previous, content);
        if (score >= config.similarityThreshold) {
          heat += config.perSimilar;
        }
      }
      await services.db.cache.setString(lastKey, snippet, 600_000);

      if (config.multiplierEnabled && panicActive) {
        heat = Math.round(heat * config.multiplierBase);
      }

      return updateHeat(services, heatKey, heat, config.decayPerMinute);
    },
    { lockTtlMs: 5_000, deadlineMs: 2_000 },
  ).catch((error) => {
    if (acquired) throw error;
    return null;
  });

  if (locked !== null) return locked;

  services.observability?.logger?.warn?.("automod heat lock unavailable", {
    guildId,
    userId,
  });
  return {
    heat:
      config.multiplierEnabled && panicActive
        ? Math.round(filterHeat * config.multiplierBase)
        : filterHeat,
    previous: 0,
  };
}

async function timeoutMember(
  member: GuildMember,
  minutes: number,
  reason: string,
): Promise<boolean> {
  return member
    .timeout(minutes * 60_000, reason)
    .then(() => true)
    .catch(() => false);
}

async function punish(
  services: ModuleServices,
  message: Message,
  member: GuildMember,
  config: AutomodConfig,
  heat: number,
  deleted: boolean,
): Promise<string> {
  const guild = message.guild;
  if (!guild) return "failed";
  const security = await getSecurityConfig(services, guild.id);
  if (!security) return "failed";
  const reason = `Automod heat ${heat}`;

  if (config.quarantineThreshold > 0 && heat >= config.quarantineThreshold) {
    return applyResponse(
      services,
      guild,
      security,
      member.id,
      "quarantine",
      reason,
    );
  }
  if (config.timeoutThreshold > 0 && heat >= config.timeoutThreshold) {
    return (await timeoutMember(member, config.timeoutMinutes, reason))
      ? "timed out"
      : "failed";
  }
  if (config.warnThreshold > 0 && heat >= config.warnThreshold) {
    const payload = cardMessage(
      makeWarningCard("Automod warning", [
        { label: "Heat", value: String(heat) },
        {
          label: "Next step",
          value:
            config.timeoutThreshold > 0
              ? `A timeout starts at ${config.timeoutThreshold} heat and lasts ${durationLabel(config.timeoutMinutes)}.`
              : "Staff can see this warning in the security log.",
        },
      ]),
    );
    if (deleted) {
      if ("send" in message.channel) {
        await message.channel.send(payload).catch(() => undefined);
      }
    } else {
      await message.reply(payload).catch(() => undefined);
    }
    return "warned";
  }
  return "logged";
}

async function isExempt(
  services: ModuleServices,
  member: GuildMember,
  guild: Guild,
  security: Parameters<typeof isTrusted>[2],
  channelId: string,
): Promise<boolean> {
  if (isTrusted(member, guild, security)) return true;
  if (await isShopExempt(services, guild.id, member.id)) return true;
  const cache = services.db.cache;
  const key = securityKey("automod", "bypass", guild.id, member.id);
  const load = () =>
    hasPermitAccess(
      services,
      {
        guildId: guild.id,
        userId: member.id,
        roleIds: roleIdsFrom(member, guild.id),
        channelId,
        guildOwnerId: guild.ownerId,
      },
      "automod.bypass",
      { memberPermissions: member.permissions },
    );
  if (!cache.distributed) return load();
  const cached = await cache
    .getOrLoad<boolean>(key, 60_000, load)
    .catch(() => null);
  return cached === true;
}

const onMessageListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;
    const guild = message.guild;
    const member = message.member;
    if (!member) return;
    if (!services.modules.isEnabled(guild.id, ModuleName)) return;

    const bundle = await readSecurityBundle(
      services,
      guild.id,
      ModuleName,
      AutomodConfigSchema,
      ModuleName,
    );
    if (!bundle) return;
    const { config, security } = bundle;
    warnInvalidRegexPatterns(
      services,
      "automod",
      guild.id,
      "regexRules",
      config.regexRules,
    );

    if (await isExempt(services, member, guild, security, message.channelId)) {
      return;
    }

    const { reasons: filterReasons, heat: filterHeat } = applyFilters(
      message,
      config,
    );

    const panicActive = Boolean(
      await getStoredJson(services, securityKey("panic", guild.id)),
    );

    const { heat: total, previous } = await processUserHeat(
      services,
      guild.id,
      member.id,
      message.content,
      filterHeat,
      panicActive,
      config,
    );

    if (config.lockdownMentionThreshold > 0 && !panicActive) {
      const mentions = countMessageMentions(message);
      if (mentions > 0) {
        const count = await incrementWindow(
          services,
          securityKey("automod", "mentions", guild.id),
          config.lockdownWindowSeconds,
          mentions,
        );
        if (count >= config.lockdownMentionThreshold) {
          const lockdown = services.capabilities?.get<LockdownCapabilityApi>(
            LockdownCapability,
          );
          const engaged = lockdown
            ? await lockdown
                .engage(
                  guild.id,
                  `Mention flood: ${count} mentions in ${config.lockdownWindowSeconds}s`,
                )
                .catch(() => false)
            : false;
          if (engaged) {
            await sendSecurityLog(
              services,
              guild.id,
              securityCard(
                "Lockdown triggered",
                [
                  {
                    rows: [
                      {
                        label: "Cause",
                        value: `Mention flood · ${count} mentions in ${windowLabel(config.lockdownWindowSeconds)}`,
                      },
                      {
                        label: "Lockdown",
                        value: durationLabel(config.lockdownDurationMinutes),
                      },
                    ],
                  },
                ],
                { accent: "danger" },
              ),
            );
          }
        }
      }
    }

    let deleted = false;
    if (filterReasons.length > 0) {
      deleted = await message
        .delete()
        .then(() => true)
        .catch(() => false);
    }

    if (
      filterReasons.length > 0 &&
      config.filterTimeoutMinutes > 0 &&
      (await timeoutMember(
        member,
        config.filterTimeoutMinutes,
        `Automod filter: ${filterReasons.join(", ")}`,
      ))
    ) {
      await sendSecurityLog(
        services,
        guild.id,
        securityCard(
          "Automod filter",
          [
            {
              rows: [
                { label: "Member", value: `<@${member.id}>` },
                { label: "Channel", value: `<#${message.channelId}>` },
                { label: "Matched", value: filterReasons.join(", ") },
                {
                  label: "Action",
                  value: `Timed out for ${durationLabel(config.filterTimeoutMinutes)}`,
                },
              ],
            },
          ],
          { accent: "warning", footer: `Member ID ${member.id}` },
        ),
      );
      return;
    }

    const shouldQuarantine =
      config.quarantineThreshold > 0 && total >= config.quarantineThreshold;
    const shouldTimeout =
      config.timeoutThreshold > 0 && total >= config.timeoutThreshold;
    const shouldWarn =
      config.warnThreshold > 0 &&
      total >= config.warnThreshold &&
      previous < config.warnThreshold;

    if (!shouldQuarantine && !shouldTimeout && !shouldWarn) {
      if (filterReasons.length > 0) {
        await sendSecurityLog(
          services,
          guild.id,
          securityCard(
            "Automod filter",
            [
              {
                rows: [
                  { label: "Member", value: `<@${member.id}>` },
                  { label: "Channel", value: `<#${message.channelId}>` },
                  { label: "Matched", value: filterReasons.join(", ") },
                  { label: "Heat", value: String(total) },
                ],
              },
            ],
            { accent: "warning", footer: `Member ID ${member.id}` },
          ),
        );
      }
      return;
    }

    const outcome = await punish(
      services,
      message,
      member,
      config,
      total,
      deleted,
    );
    if (outcome === "timed out" || outcome === "quarantined") {
      await deleteStored(
        services,
        securityKey("automod", "heat", guild.id, member.id),
      );
    }
    await sendSecurityLog(
      services,
      guild.id,
      securityCard(
        "Automod escalation",
        [
          {
            rows: [
              { label: "Member", value: `<@${member.id}>` },
              { label: "Channel", value: `<#${message.channelId}>` },
              { label: "Heat", value: String(total) },
              { label: "Matched", value: filterReasons.join(", ") || "Heat" },
              { label: "Action", value: outcome },
            ],
          },
        ],
        { accent: "danger", footer: `Member ID ${member.id}` },
      ),
    );
  },
};

const automodCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("automod")
    .setDescription("Inspect or reset automod heat")
    .addSubcommand((sub) =>
      sub
        .setName("status")
        .setDescription("Show your current heat")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member to inspect")
            .setRequired(false),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("reset")
        .setDescription("Clear a member's heat")
        .addUserOption((option) =>
          option
            .setName("user")
            .setDescription("Member to reset")
            .setRequired(true),
        ),
    ),
  requiredPermit: "admin.config",
  async execute(interaction, services) {
    if (!interaction.guildId) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Server only", [
            { label: "Why", value: "Automod runs per server." },
            { label: "Next", value: "Run `/automod status` inside a server." },
          ]),
        ),
      );
      return;
    }
    const read = await readModuleConfig(
      services,
      interaction.guildId,
      ModuleName,
      AutomodConfigSchema,
      ModuleName,
    );
    if (!read.ok) {
      await interaction.reply(
        ephemeralCard(
          makeErrorCard("Automod unavailable", [
            {
              label: "Why",
              value: "I could not read this server's automod settings.",
            },
            { label: "Next", value: "Try again, then check `/lumi`." },
          ]),
        ),
      );
      return;
    }
    const config = read.config;
    const sub = interaction.options.getSubcommand();
    const target = interaction.options.getUser("user") ?? interaction.user;

    if (sub === "reset") {
      await deleteStored(
        services,
        securityKey("automod", "heat", interaction.guildId, target.id),
      );
      await interaction.reply(
        ephemeralCard(
          makeSuccessCard("Heat cleared", [
            { label: "Member", value: `<@${target.id}>` },
            { label: "Heat", value: "0" },
          ]),
        ),
      );
      return;
    }

    const stored = await getStoredJson<HeatState>(
      services,
      securityKey("automod", "heat", interaction.guildId, target.id),
    );
    const currentHeat = computeDecayedHeat(stored, config.decayPerMinute);
    const enabled = services.modules.isEnabled(
      interaction.guildId,
      ModuleName,
    );
    const healthy = securityCounterStoreHealthy(services);
    const threshold = (value: number) =>
      value > 0 ? `${value} heat` : "Off";
    const allowlist = (list: readonly string[]) =>
      list.length > 0 ? `${countLabel(list.length, "entry", "entries")} allowed` : "No exceptions";

    await interaction.reply(
      ephemeralCard(
        settingsCard(
          "Automod",
          `Heat for <@${target.id}> and the limits that escalate it · settings in \`/lumi\``,
          [
            {
              label: "Member",
              rows: [
                { label: "Heat", value: String(currentHeat) },
                { label: "Warn at", value: threshold(config.warnThreshold) },
                { label: "Timeout at", value: threshold(config.timeoutThreshold) },
                {
                  label: "Quarantine at",
                  value: threshold(config.quarantineThreshold),
                },
                {
                  label: "Decays",
                  value: `${config.decayPerMinute} heat per minute`,
                },
              ],
            },
            {
              label: "Filters",
              rows: [
                {
                  label: "Mentions",
                  value:
                    config.maxMentions > 0
                      ? `${config.maxMentions} per message`
                      : "Off",
                },
                {
                  label: "Invites",
                  value: config.blockInvites
                    ? `Blocked · ${allowlist(config.inviteAllowlist)}`
                    : "Allowed",
                },
                {
                  label: "Links",
                  value: config.blockLinks
                    ? `Blocked · ${allowlist(config.linkAllowlist)}`
                    : "Allowed",
                },
                {
                  label: "Terms",
                  value: countLabel(config.terms.length, "term"),
                },
                {
                  label: "Regex rules",
                  value: countLabel(config.regexRules.length, "rule"),
                },
              ],
            },
            {
              label: "Responses",
              rows: [
                {
                  label: "Filter timeout",
                  value:
                    config.filterTimeoutMinutes > 0
                      ? durationLabel(config.filterTimeoutMinutes)
                      : "Off",
                },
                {
                  label: "Similarity",
                  value:
                    config.perSimilar > 0
                      ? `${Math.round(config.similarityThreshold * 100)}%`
                      : "Off",
                },
                {
                  label: "Panic multiplier",
                  value: config.multiplierEnabled
                    ? `×${config.multiplierBase} while panic mode is active`
                    : "Off",
                },
                {
                  label: "Mention lockdown",
                  value:
                    config.lockdownMentionThreshold > 0
                      ? `${config.lockdownMentionThreshold} mentions per ${windowLabel(config.lockdownWindowSeconds)} → ${durationLabel(config.lockdownDurationMinutes)} lockdown`
                      : "Off",
                },
                { label: "Counter store", value: counterStoreLabel(healthy) },
              ],
            },
          ],
          [],
          {
            statusBadge: {
              status: enabled ? "online" : "paused",
              label: enabled ? "Active" : "Off",
            },
            thumbnailUrl:
              interaction.guild?.iconURL({ size: 256 }) ?? undefined,
            footer: healthy
              ? undefined
              : "Mention windows are counted in this process only until the counter store returns.",
          },
        ),
      ),
    );
  },
};

const automodModule: ModuleDefinition = defineModule({
  name: ModuleName,
  displayName: "Automod",
  emoji: "🤖",
  description:
    "Heat-based automod with 13 filters, escalating punishments, and permit-based immunity",
  version: "2.0.0",
  config: AutomodConfigSchema,
  commands: [automodCommand],
  listeners: [onMessageListener],
  permitNodes: ["admin.config", "automod.bypass", "security.automod.bypass"],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info(`[${ModuleName}] Module loaded`);
    return registerAutomodExemption(services);
  },
  async onUnload(services) {
    services.observability.logger.info(`[${ModuleName}] Module unloaded`);
  },
});

export default automodModule;

export type { AutomodConfig };
