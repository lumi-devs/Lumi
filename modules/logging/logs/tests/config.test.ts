import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  defaultLoggingConfig,
  getLoggingConfig,
  isIgnoredChannel,
  LoggingConfigSchema,
  resolveEventRoute,
  resolveLogChannel,
} from "../config.js";

const guildId = "guild-1";

function servicesWithConfig(
  stored: unknown,
  options: { enabled?: boolean; readError?: Error } = {},
) {
  const warn = vi.fn();
  const services = createMockModuleServices({
    moduleName: "logs",
    moduleConfig: {
      read: async () => {
        if (options.readError) throw options.readError;
        return stored;
      },
      save: async () => undefined,
    },
    modules: {
      isEnabled: () => options.enabled ?? true,
    },
    observability: { logger: { warn } },
  });
  return { services, warn };
}

describe("logging config", () => {
  it("defaults every channel to null and every event toggle to on", () => {
    const config = LoggingConfigSchema.parse({});
    expect(config.membersLogChannel).toBeNull();
    expect(config.messageLogChannel).toBeNull();
    expect(config.editLogChannel).toBeNull();
    expect(config.deleteLogChannel).toBeNull();
    expect(config.rolesLogChannel).toBeNull();
    expect(config.channelsLogChannel).toBeNull();
    expect(config.voiceLogChannel).toBeNull();
    expect(config.serverLogChannel).toBeNull();
    expect(config.moderationLogChannel).toBeNull();
    expect(config.logMemberJoins).toBe(true);
    expect(config.logModerationActions).toBe(true);
    expect(config.ignoredChannels).toEqual([]);
    expect(config).toEqual(defaultLoggingConfig);
  });

  it("resolves one channel per category", () => {
    const config = LoggingConfigSchema.parse({
      membersLogChannel: "1",
      messageLogChannel: "2",
      rolesLogChannel: "3",
      channelsLogChannel: "4",
      voiceLogChannel: "5",
      serverLogChannel: "6",
      moderationLogChannel: "7",
    });

    expect(resolveLogChannel(config, "memberJoin")).toBe("1");
    expect(resolveLogChannel(config, "memberTimeout")).toBe("1");
    expect(resolveLogChannel(config, "messageCreate")).toBe("2");
    expect(resolveLogChannel(config, "roleChange")).toBe("3");
    expect(resolveLogChannel(config, "channelChange")).toBe("4");
    expect(resolveLogChannel(config, "threadChange")).toBe("4");
    expect(resolveLogChannel(config, "voiceJoin")).toBe("5");
    expect(resolveLogChannel(config, "voiceState")).toBe("5");
    expect(resolveLogChannel(config, "serverChange")).toBe("6");
    expect(resolveLogChannel(config, "moderationBan")).toBe("7");
  });

  it("keeps the existing message edit and delete overrides", () => {
    const override = LoggingConfigSchema.parse({
      messageLogChannel: "2",
      editLogChannel: "3",
      deleteLogChannel: "4",
    });
    expect(resolveLogChannel(override, "messageEdit")).toBe("3");
    expect(resolveLogChannel(override, "messageDelete")).toBe("4");
    expect(resolveLogChannel(override, "messageBulkDelete")).toBe("4");

    const fallback = LoggingConfigSchema.parse({ messageLogChannel: "2" });
    expect(resolveLogChannel(fallback, "messageEdit")).toBe("2");
    expect(resolveLogChannel(fallback, "messageDelete")).toBe("2");
  });

  it("returns null when an event toggle or its channel is missing", () => {
    const config = LoggingConfigSchema.parse({ membersLogChannel: "1" });
    expect(resolveLogChannel(config, "messageDelete")).toBeNull();

    const toggledOff = LoggingConfigSchema.parse({
      membersLogChannel: "1",
      logMemberJoins: false,
    });
    expect(resolveLogChannel(toggledOff, "memberJoin")).toBeNull();
    expect(resolveLogChannel(toggledOff, "memberLeave")).toBe("1");
  });

  it("excludes ignored channels only from message events", () => {
    const config = LoggingConfigSchema.parse({
      messageLogChannel: "1",
      ignoredChannels: ["9"],
    });
    expect(isIgnoredChannel(config, "9")).toBe(true);
    expect(isIgnoredChannel(config, "8")).toBe(false);
    expect(isIgnoredChannel(config, null)).toBe(false);
  });

  it("reads stored configuration through the module config service", async () => {
    const { services } = servicesWithConfig({ membersLogChannel: "1" });
    const config = await getLoggingConfig(services, guildId);
    expect(config.membersLogChannel).toBe("1");
  });

  it("falls back to defaults and warns on an invalid stored value", async () => {
    const { services, warn } = servicesWithConfig({
      membersLogChannel: 42,
      ignoredChannels: "not-a-list",
    });
    const config = await getLoggingConfig(services, guildId);
    expect(config).toEqual(defaultLoggingConfig);
    expect(warn).toHaveBeenCalledWith(
      "[logging] invalid configuration, using defaults",
      expect.objectContaining({ guildId }),
    );
  });

  it("falls back to defaults and warns when the config read fails", async () => {
    const { services, warn } = servicesWithConfig(null, {
      readError: new Error("db down"),
    });
    const config = await getLoggingConfig(services, guildId);
    expect(config).toEqual(defaultLoggingConfig);
    expect(warn).toHaveBeenCalledWith(
      "[logging] config read failed",
      expect.objectContaining({ guildId }),
    );
  });

  it("does not resolve a route while the module is disabled", async () => {
    const { services } = servicesWithConfig(
      { membersLogChannel: "1" },
      { enabled: false },
    );
    expect(await resolveEventRoute(services, guildId, "memberJoin")).toBeNull();
  });

  it("resolves a route only when the channel is configured", async () => {
    const { services } = servicesWithConfig({
      membersLogChannel: "1",
      ignoredChannels: ["9"],
    });
    const route = await resolveEventRoute(services, guildId, "memberJoin");
    expect(route?.channelId).toBe("1");
    expect(route?.config.membersLogChannel).toBe("1");
    expect(
      await resolveEventRoute(services, guildId, "messageDelete"),
    ).toBeNull();
  });
});
