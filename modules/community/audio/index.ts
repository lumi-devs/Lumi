import {
  type Disposer,
  defineModule,
  type ModuleDefinition,
} from "@lumi/module-kit";
import { audioCommands } from "./commands.js";
import { AudioConfigSchema } from "./config.js";
import { AudioControlPermitNode, AudioModuleName } from "./constants.js";
import {
  connectAudioNodes,
  destroyLavalink,
  initLavalink,
  isLavalinkAvailable,
} from "./lavalink.js";
import { resolveAudioEnv } from "./lib/env.js";
import { audioInteractionListener, voiceStateListener } from "./listeners.js";
import { restoreAudioSessions } from "./player.js";
import { createAudioRpcRoutes } from "./rpc.js";
import { AudioServerManager } from "./server-manager.js";
import {
  getAudioManager,
  getGuildConfig,
  getGuildQueue,
  getVoicePlayer,
} from "./service.js";

let serverManager: AudioServerManager | null = null;

const audioModule: ModuleDefinition = defineModule({
  name: AudioModuleName,
  displayName: "Music & Audio",
  emoji: "🎵",
  description:
    "High-fidelity audio playback, queue management, and interactive controls",
  version: "2.0.0",
  config: AudioConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      if (!services.db.audio) return { savedTracks: [], history: [] };
      const [savedTracks, history] = await Promise.all([
        services.db.audio.getSavedTracks(userId, 50, 0),
        services.db.audio.getHistory(guildId, 100),
      ]);
      return {
        savedTracks,
        history: history.filter((entry) => entry.playedBy === userId),
      };
    },
    async deleteUserData() {
      return { deleted: 0 };
    },
  },
  commands: audioCommands,
  permitNodes: [AudioControlPermitNode],
  listeners: [voiceStateListener, audioInteractionListener],
  tasks: [],
  async onLoad(services) {
    const env = resolveAudioEnv();
    const disposers: Disposer[] = [];
    const health = services.observability.healthMonitor;
    if (health) {
      health.register({
        name: "audio",
        check: async () => {
          const available = isLavalinkAvailable();
          return {
            healthy: available,
            details: available
              ? `${env.engine} node connected`
              : `unavailable: no ${env.engine} node connected`,
          };
        },
      });
      disposers.push(() => health.unregister("audio"));
    }

    const shoukaku = initLavalink(services.client, !env.managed);
    let restoreRunning = false;
    const runRestore = async () => {
      if (restoreRunning || !isLavalinkAvailable()) return;
      restoreRunning = true;
      try {
        await restoreAudioSessions(
          services,
          (guildId) => getGuildQueue(guildId, services),
          (guildId) => getVoicePlayer(guildId, services),
          async (guildId) =>
            (await getGuildConfig(guildId, services)).autoDisconnectDelaySec,
        );
      } catch (error) {
        services.observability.logger.error(
          "[audio] session restore failed",
          { error },
        );
      } finally {
        restoreRunning = false;
      }
    };
    // Restore on the first ready and again after every node failover.
    shoukaku.on("ready", () => {
      void runRestore();
    });
    if (services.client.isReady()) {
      void runRestore();
    } else {
      services.client.once("clientReady", () => {
        void runRestore();
      });
    }

    if (env.managed) {
      serverManager = new AudioServerManager({
        engine: env.engine,
        host: env.host,
        port: env.port,
        password: env.password,
        nodelinkCluster: env.nodelinkCluster,
        log: (msg) =>
          services.observability.logger.info(`[audio:server] ${msg}`),
      });
      void serverManager
        .ensureRunning()
        .then(() => connectAudioNodes())
        .catch((err) => {
          services.observability.logger.warn(
            `[audio] ${env.engine} server start failed: ${(err as Error).message}`,
          );
        });
    }
    services.observability.logger.info(
      `[audio] Music module loaded (engine: ${env.engine})`,
    );
    const audioManager = getAudioManager(services);
    if (services.capabilities) {
      disposers.push(services.capabilities.provide("audio", audioManager));
    }
    if (services.rpc) {
      for (const route of createAudioRpcRoutes(audioManager, {
        getPlayer: (guildId) => getVoicePlayer(guildId, services),
      })) {
        disposers.push(services.rpc.registerRoute(route));
      }
    }
    return disposers;
  },
  async onUnload(services) {
    destroyLavalink();
    if (serverManager) {
      await serverManager.stop();
      serverManager = null;
    }
    services.observability.logger.info("[audio] Music module unloaded");
  },
});

export default audioModule;
