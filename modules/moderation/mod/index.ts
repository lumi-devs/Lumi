import { defineModule, type ModuleDefinition } from "@lumi/module-kit";
import {
  appealDecisionComponent,
  appealOpenComponent,
  appealReasonComponent,
  deleteAppealData,
} from "./appeals.js";
import { appealDef } from "./commands/appeal.js";
import { banAdd, banRemove } from "./commands/ban.js";
import {
  caseDef,
  caseSearchPaginationComponent,
  casesDef,
  casesPaginationComponent,
} from "./commands/case.js";
import {
  lockDef,
  lockdownDef,
  unlockDef,
} from "./commands/channel.js";
import { kickDef } from "./commands/kick.js";
import { myWarningsDef } from "./commands/mywarnings.js";
import { noteDef } from "./commands/note.js";
import { purgeDef } from "./commands/purge.js";
import { quarantineDef, unquarantineDef } from "./commands/quarantine.js";
import {
  restrictDef,
  restrictionExpiryTask,
  restrictionRolesDef,
  restrictionsDef,
  unrestrictDef,
} from "./commands/restrictions.js";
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
import { auditReconcileTask } from "./reconciliation.js";
import { registerRestrictionCaseTypes } from "./restrictions.js";
import { moderationRpcRoutes } from "./rpc.js";
import { registerQuietMode } from "./shopPerks.js";

const modModule: ModuleDefinition = defineModule({
  name: ModerationModuleName,
  displayName: "Moderation",
  emoji: "🛡️",
  description:
    "Case-backed moderation with bans, kicks, timeouts, warns, appeals, case search, purge, notes, lockdown, softban, quarantine, voice mute, and restriction roles",
  version: "2.2.0",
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
      const removedAppeals = await deleteAppealData(services, guildId, userId);
      const removedRestrictions = await services.db.moduleData
        .deleteForGuildUser(guildId, ModerationModuleName, userId)
        .catch(() => 0);
      return {
        anonymised,
        notes: [
          `Anonymised ${anonymised} moderation case record(s) for ${userId}`,
          `Removed ${removedAppeals} appeal record(s) for ${userId}`,
          `Removed ${removedRestrictions} stored restriction record(s) for ${userId}`,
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
    restrictDef,
    unrestrictDef,
    restrictionsDef,
    restrictionRolesDef,
    vcmuteDef,
    vcmuteRemoveDef,
    caseDef,
    casesDef,
    appealDef,
    myWarningsDef,
  ],
  components: [
    appealOpenComponent,
    appealReasonComponent,
    appealDecisionComponent,
    casesPaginationComponent,
    caseSearchPaginationComponent,
  ],
  listeners: [],
  tasks: [
    vcmuteExpiryTask,
    timeoutExpiryTask,
    auditReconcileTask,
    restrictionExpiryTask,
  ],
  rpcRoutes: moderationRpcRoutes,
  async onLoad(services) {
    registerRestrictionCaseTypes(services);
    return registerQuietMode(services);
  },
  async onUnload(services) {
    clearUnmuteTimers();
    services.observability.logger.info("[mod] Module unloaded");
  },
});

export default modModule;
