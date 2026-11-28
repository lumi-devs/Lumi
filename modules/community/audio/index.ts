import { defineModule, type ModuleDefinition } from "@lumi/module-kit";
import { audioCommands } from "./commands.js";
import { AudioConfigSchema } from "./config.js";
import { AudioModuleName } from "./constants.js";
import { audioInteractionListener, voiceStateListener } from "./listeners.js";
import { initLavalink } from "./lavalink.js";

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
    try {
      initLavalink(services.client);
    } catch (err) {
      services.observability.logger.warn(`[audio] Lavalink init deferred: ${(err as Error).message}`);
    }
    services.observability.logger.info("[audio] Music module loaded");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("[audio] Music module unloaded");
  },
});

export default audioModule;
