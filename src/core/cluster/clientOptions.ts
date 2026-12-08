import {
  type ClientOptions,
  GatewayIntentBits,
  Options,
  Partials,
} from "discord.js";

export interface ProductionClientOptions {
  shards?: number | number[];
  shardCount?: number;
  leanMemory?: boolean;
  intents?: number[];
  partials?: Partials[];
}

const BaseIntents = [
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

const BasePartials = [
  Partials.Message,
  Partials.Channel,
  Partials.Reaction,
  Partials.GuildMember,
  Partials.User,
  Partials.GuildScheduledEvent,
];

export function getProductionClientOptions(
  options: ProductionClientOptions = {},
): ClientOptions {
  const isLean = options.leanMemory ?? true;
  const intents = options.intents ?? [
    ...BaseIntents,
    ...(isLean ? [] : [GatewayIntentBits.GuildPresences]),
  ];

  const clientOptions: ClientOptions = {
    intents,
    partials: options.partials ?? BasePartials,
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
      messages: { interval: 180, lifetime: 900 },
      users: {
        interval: 300,
        filter: () => (user) => !user.bot,
      },
      threads: { interval: 600, lifetime: 1800 },
    };
  }

  return clientOptions;
}
