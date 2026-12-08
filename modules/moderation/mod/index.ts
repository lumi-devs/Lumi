import { defineModule, type ModuleDefinition } from "@lumi/module-kit";
import { banAdd, banRemove } from "./commands/ban.js";
import { caseDef, casesDef, casesPaginationListener } from "./commands/case.js";
import {
  lockDef,
  lockdownDef,
  unlockDef,
} from "./commands/channel.js";
import { kickDef } from "./commands/kick.js";
import { noteDef } from "./commands/note.js";
import { purgeDef } from "./commands/purge.js";
import { quarantineDef, unquarantineDef } from "./commands/quarantine.js";
import { softbanDef } from "./commands/softban.js";
import { timeoutDef, timeoutExpiryTask } from "./commands/timeout.js";
import {
  clearUnmuteTimers,
  vcmuteDef,
  vcmuteExpiryTask,
  vcmuteRemoveDef,
} from "./commands/voice.js";
import { warnDef } from "./commands/warn.js";
import { ModerationConfigSchema } from "./config.js";
import { ModerationModuleName } from "./constants.js";
import { registerQuietMode } from "./shopPerks.js";

const modModule: ModuleDefinition = defineModule({
  name: ModerationModuleName,
  displayName: "Moderation",
  emoji: "🛡️",
  description:
    "Case-backed moderation with bans, kicks, timeouts, warns, purge, notes, lockdown, softban, quarantine, voice mute",
  version: "2.0.0",
  config: ModerationConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return services.db.moderation.exportForUser(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      const anonymised = await services.db.moderation.anonymiseUser(
        guildId,
        userId,
      );
      return {
        anonymised,
        notes: [
          `Anonymised ${anonymised} moderation case record(s) for ${userId}`,
        ],
      };
    },
  },
  commands: [
    banAdd,
    banRemove,
    kickDef,
    timeoutDef,
    warnDef,
    purgeDef,
    noteDef,
    lockDef,
    unlockDef,
    lockdownDef,
      softbanDef,
    quarantineDef,
    unquarantineDef,
    vcmuteDef,
    vcmuteRemoveDef,
    caseDef,
    casesDef,
  ],
  listeners: [casesPaginationListener],
  tasks: [vcmuteExpiryTask, timeoutExpiryTask],
  async onLoad(services) {
    return registerQuietMode(services);
  },
  async onUnload(services) {
    clearUnmuteTimers();
    services.observability.logger.info("[mod] Module unloaded");
  },
});

export default modModule;
