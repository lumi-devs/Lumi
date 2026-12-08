import {
  defineModule,
  type ListenerDefinition,
  type ModuleDefinition,
  type ModuleServices,
  type TaskDefinition,
} from "@lumi/module-kit";
import type { Interaction } from "discord.js";
import { ticketCommand } from "./commands/index.js";
import { TicketsConfigSchema } from "./config.js";
import { TicketsModuleName } from "./constants.js";
import { handleTicketInteraction } from "./interactions.js";
import {
  ticketChannelDeleteListener,
  ticketMessageListener,
  ticketThreadDeleteListener,
} from "./listeners.js";
import { clearTicketChannelCache } from "./repository.js";
import { clearTicketSessions } from "./sessions.js";
import {
  sweepExpiredClosedTickets,
  sweepInactiveTickets,
} from "./ticket-service.js";

const ticketInteractionListener: ListenerDefinition = {
  event: "interactionCreate",
  async handler(interaction: Interaction, services: ModuleServices) {
    await handleTicketInteraction(interaction, services);
  },
};

const autoCloseTask: TaskDefinition = {
  name: "auto-close",
  cron: "*/5 * * * *",
  timezone: "UTC",
  async handler(services) {
    await sweepInactiveTickets(services);
  },
};

const retentionTask: TaskDefinition = {
  name: "retention-cleanup",
  cron: "23 3 * * *",
  timezone: "UTC",
  async handler(services) {
    await sweepExpiredClosedTickets(services);
  },
};

const ticketsModule: ModuleDefinition = defineModule({
  name: TicketsModuleName,
  displayName: "Tickets",
  emoji: "🎫",
  description:
    "Private support ticket threads with categories, claims, priorities, notes, tags, transcripts, and feedback",
  version: "2.0.0",
  config: TicketsConfigSchema,
  dataLifecycle: {
    async exportUserData(services, guildId, userId) {
      return services.db.tickets.listTicketsForUser(guildId, userId);
    },
    async deleteUserData(services, guildId, userId) {
      return services.db.tickets.anonymiseUserData(guildId, userId);
    },
  },
  commands: [ticketCommand],
  // `/ticket` has no command-wide permit: the opener must be able to close,
  // leave feedback on, and inspect their own ticket. Each subcommand keeps its
  // own admin/staff/opener gate. These nodes are the module's operator contract.
  permitNodes: ["tickets.manage", "tickets.admin"],
  listeners: [
    ticketMessageListener,
    ticketInteractionListener,
    ticketThreadDeleteListener,
    ticketChannelDeleteListener,
  ],
  tasks: [autoCloseTask, retentionTask],
  async onLoad(services) {
    services.observability.logger.info("[tickets] Module loaded");
    return [];
  },
  async onUnload(services) {
    clearTicketSessions();
    clearTicketChannelCache();
    services.observability.logger.info("[tickets] Module unloaded");
  },
});

export default ticketsModule;
