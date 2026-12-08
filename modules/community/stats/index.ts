import {
  defineModule,
  type ModuleDefinition,
  type TaskDefinition,
} from "@lumi/module-kit";
import {
  statsListeners as statsButtonListeners,
  statsCommand,
} from "./commands.js";
import { StatsConfigSchema } from "./config.js";
import { StatsModuleName, StatsPermitNode } from "./constants.js";
import { purgeOldStats } from "./retention.js";
import { captureAllSnapshots } from "./snapshots.js";
import {
  discardPendingCounters,
  flushStatsCounters,
  flushVoiceSessions,
  shutdownStatsTracking,
  statsListeners as trackingListeners,
} from "./tracking.js";

const snapshotTask: TaskDefinition = {
  name: "snapshot",
  cron: "*/10 * * * *",
  timezone: "UTC",
  async handler(services) {
    await captureAllSnapshots(services);
  },
};

const voiceFlushTask: TaskDefinition = {
  name: "voice-flush",
  cron: "*/5 * * * *",
  timezone: "UTC",
  async handler(services) {
    await flushVoiceSessions(services);
    await flushStatsCounters();
  },
};

const retentionTask: TaskDefinition = {
  name: "retention",
  cron: "0 4 * * *",
  timezone: "UTC",
  async handler(services) {
    await purgeOldStats(services);
  },
};

const statsModule: ModuleDefinition = defineModule({
  name: StatsModuleName,
  displayName: "Server Stats",
  emoji: "📊",
  description:
    "Server statistics with message, voice, member, status, and boost tracking",
  version: "1.0.0",
  config: StatsConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      const epoch = new Date(0);
      const [messageBuckets, voiceBuckets, events] = await Promise.all([
        services.db.stats.findMessageBucketsForUser(
          guildId,
          userId,
          epoch,
        ),
        services.db.stats.findVoiceBucketsForUser(guildId, userId, epoch),
        services.db.stats.listEventsForUser(guildId, userId),
      ]);
      return { messageBuckets, voiceBuckets, events };
    },
    async deleteUserData(services, guildId, userId) {
      discardPendingCounters(guildId, userId);
      const result = await services.db.stats.deleteUserData(
        guildId,
        userId,
      );
      return {
        deleted: result.messageBuckets + result.voiceBuckets + result.events,
      };
    },
  },
  commands: [statsCommand],
  permitNodes: [StatsPermitNode],
  listeners: [...trackingListeners, ...statsButtonListeners],
  tasks: [snapshotTask, voiceFlushTask, retentionTask],
  async onLoad(services) {
    services.observability.logger.info("[stats] Module loaded");
    return [];
  },
  async onUnload(services) {
    await shutdownStatsTracking(services);
    services.observability.logger.info("[stats] Module unloaded");
  },
});

export default statsModule;
