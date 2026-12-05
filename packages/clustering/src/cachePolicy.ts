import {
  type ClientOptions,
  GatewayIntentBits,
  Options,
  Partials,
} from "discord.js";

export interface ProductionClientOptions {
  /** Shard IDs to run on this client instance */
  shards?: number | number[];
  /** Total shard count across all bot instances */
  shardCount?: number;
  /** Whether to enforce lean memory limits for 1M+ server operation (default: true) */
  leanMemory?: boolean;
  /** Custom extra intents if needed */
  intents?: number[];
  /** Custom partials if needed */
  partials?: Partials[];
}

/**
 * Returns optimized Discord.js ClientOptions tuned for high scale (10,000 to 1,000,000+ servers).
 *
 * Key safeguards:
 * 1. Presences disabled (presences consume >80% of gateway bandwidth and explode V8 heap).
 * 2. Strict cache limits via Options.cacheWithLimits:
 *    - GuildMemberManager: 10 (only active interactors & self bot user)
 *    - MessageManager: 20 (bounded message history)
 *    - UserManager: 50 (bounded user cache)
 *    - PresenceManager: 0 (zero presence caching)
 *    - ThreadManager / StageInstanceManager: 0
 * 3. Aggressive automated sweepers to reclaim memory every few minutes.
 */
export function getProductionClientOptions(
  options: ProductionClientOptions = {},
): ClientOptions {
  const isLean = options.leanMemory ?? true;

  const baseIntents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildWebhooks,
    GatewayIntentBits.GuildScheduledEvents,
  ];

  // In non-lean development environments, preserve presences only if explicitly requested
  if (!isLean) {
    baseIntents.push(GatewayIntentBits.GuildPresences);
  }

  const basePartials = [
    Partials.Message,
    Partials.Channel,
    Partials.Reaction,
    Partials.GuildMember,
    Partials.User,
    Partials.GuildScheduledEvent,
  ];

  const clientOptions: ClientOptions = {
    intents: options.intents ?? baseIntents,
    partials: options.partials ?? basePartials,
  };

  if (options.shards !== undefined) {
    clientOptions.shards = options.shards;
  }
  if (options.shardCount !== undefined) {
    clientOptions.shardCount = options.shardCount;
  }

  if (isLean) {
    clientOptions.makeCache = Options.cacheWithLimits({
      GuildMemberManager: 10,
      MessageManager: 20,
      UserManager: 50,
      PresenceManager: 0,
      StageInstanceManager: 0,
      ThreadManager: 0,
      ThreadMemberManager: 0,
      ReactionManager: 10,
    });

    clientOptions.sweepers = {
      ...Options.DefaultSweeperSettings,
      messages: {
        interval: 180, // Sweep messages every 3 minutes
        lifetime: 900, // Messages older than 15 minutes are evicted
      },
      users: {
        interval: 300, // Sweep unreferenced users every 5 minutes
        filter: () => (user) => !user.bot,
      },
      threads: {
        interval: 600, // Sweep archived threads every 10 minutes
        lifetime: 1800,
      },
    };
  }

  return clientOptions;
}
