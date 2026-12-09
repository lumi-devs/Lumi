import {
  defineModule,
  type ModuleDefinition,
  type ModuleServices,
} from "@lumi/module-kit";

import { resetAuditLogCache } from "./audit.js";
import { LoggingConfigSchema } from "./config.js";
import {
  onChannelCreate,
  onChannelDelete,
  onChannelUpdate,
  onThreadCreate,
  onThreadDelete,
} from "./events/channels.js";
import {
  onGuildMemberAdd,
  onGuildMemberRemove,
  onGuildMemberUpdate,
  onUserUpdate,
} from "./events/members.js";
import {
  onMessageCreate,
  onMessageDelete,
  onMessageDeleteBulk,
  onMessageUpdate,
} from "./events/messages.js";
import { onGuildBanAdd, onGuildBanRemove } from "./events/moderation.js";
import { onRoleCreate, onRoleDelete, onRoleUpdate } from "./events/roles.js";
import { onGuildUpdate } from "./events/server.js";
import { onVoiceStateUpdate } from "./events/voice.js";
import { loggingRpcRoutes } from "./rpc.js";
import { logRuntime } from "./runtime.js";

const loggingModule: ModuleDefinition = defineModule({
  name: "logs",
  displayName: "Logging",
  emoji: "📝",
  description:
    "Per-category audit logging for members, messages, roles, channels, voice, server, and moderation",
  version: "2.1.0",
  config: LoggingConfigSchema,
  commands: [],
  listeners: [
    onGuildMemberAdd,
    onGuildMemberRemove,
    onGuildMemberUpdate,
    onUserUpdate,
    onGuildBanAdd,
    onGuildBanRemove,
    onRoleCreate,
    onRoleDelete,
    onRoleUpdate,
    onChannelCreate,
    onChannelDelete,
    onChannelUpdate,
    onThreadCreate,
    onThreadDelete,
    onVoiceStateUpdate,
    onGuildUpdate,
    onMessageCreate,
    onMessageUpdate,
    onMessageDelete,
    onMessageDeleteBulk,
  ],
  tasks: [],
  rpcRoutes: loggingRpcRoutes,
  async onUnload(services: ModuleServices) {
    logRuntime.reset();
    resetAuditLogCache();
    services.observability.logger.info("[logging] Module unloaded");
  },
});

export default loggingModule;
