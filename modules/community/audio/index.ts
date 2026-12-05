import { resolveAudioEnv } from "@lumi/audio";
import {
  type Disposer,
  defineModule,
  type ModuleDefinition,
} from "@lumi/module-kit";
import { audioCommands } from "./commands.js";
import { AudioConfigSchema } from "./config.js";
import { AudioModuleName } from "./constants.js";
import {
  connectAudioNodes,
  destroyLavalink,
  initLavalink,
} from "./lavalink.js";
import { audioInteractionListener, voiceStateListener } from "./listeners.js";
import { restoreAudioSessions } from "./player.js";
import { createAudioRpcRoutes } from "./rpc.js";
import { AudioServerManager } from "./server-manager.js";
import { getAudioManager, getGuildQueue, getVoicePlayer } from "./service.js";

let serverManager: AudioServerManager | null = null;

const audioModule: ModuleDefinition = defineModule({
  name: AudioModuleName,
  displayName: "Music & Audio",
  emoji: "🎵",
  description:
    "High-fidelity audio playback, queue management, and interactive controls",
  version: "2.0.0",
  config: AudioConfigSchema,
  commands: audioCommands,
  listeners: [voiceStateListener, audioInteractionListener],
  tasks: [],
  async onLoad(services) {
    const env = resolveAudioEnv();
    if (!env.enabled) {
      services.observability.logger.info(
        "[audio] Music module disabled (set LUMI_MUSIC_ENABLED=true to enable)",
      );
      return [];
    }

    const shoukaku = initLavalink(services.client, !env.managed);
    shoukaku.once("ready", () => {
      const runRestore = () =>
        void restoreAudioSessions(
          services,
          (guildId) => getGuildQueue(guildId, services),
          (guildId) => getVoicePlayer(guildId, services),
        );
      if (services.client.isReady()) {
        runRestore();
      } else {
        services.client.once("clientReady", runRestore);
      }
    });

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
    const disposers: Disposer[] = [];
    const audioManager = getAudioManager(services);
    if (services.capabilities) {
      disposers.push(services.capabilities.provide("audio", audioManager));
    }
    if (services.rpc) {
      for (const route of createAudioRpcRoutes(audioManager)) {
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
