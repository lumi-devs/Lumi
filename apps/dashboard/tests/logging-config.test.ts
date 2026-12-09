import { describe, expect, it } from "vitest";
import { LoggingConfigSchema } from "../../../modules/logging/logs/config.js";
import {
  LoggingChannelFields,
  LoggingToggleFields,
  parseLoggingForm,
} from "../src/lib/server/logging.js";

const SchemaChannelKeys = [
  "membersLogChannel",
  "messageLogChannel",
  "editLogChannel",
  "deleteLogChannel",
  "rolesLogChannel",
  "channelsLogChannel",
  "voiceLogChannel",
  "serverLogChannel",
  "moderationLogChannel",
] as const;

const SchemaToggleKeys = [
  "logMemberJoins",
  "logMemberLeaves",
  "logMemberNicknames",
  "logMemberRoles",
  "logMemberTimeouts",
  "logMemberProfiles",
  "logMessageCreates",
  "logMessageEdits",
  "logMessageDeletes",
  "logMessageBulkDeletes",
  "logRoleChanges",
  "logChannelChanges",
  "logThreadChanges",
  "logVoiceJoins",
  "logVoiceLeaves",
  "logVoiceMoves",
  "logVoiceStates",
  "logServerChanges",
  "logModerationActions",
] as const;

function form(values: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) {
      for (const entry of value) data.append(key, entry);
    } else {
      data.set(key, value);
    }
  }
  return data;
}

describe("logging config parity with the bot schema", () => {
  it("covers every channel and toggle the schema defines", () => {
    const parsed = LoggingConfigSchema.parse({});
    const channelKeys = Object.entries(parsed)
      .filter(([, value]) => value === null || typeof value === "string")
      .map(([key]) => key)
      .sort();
    const toggleKeys = Object.entries(parsed)
      .filter(([, value]) => typeof value === "boolean")
      .map(([key]) => key)
      .sort();

    expect(channelKeys).toEqual([...SchemaChannelKeys].sort());
    expect(toggleKeys).toEqual([...SchemaToggleKeys].sort());
    expect(LoggingChannelFields.map((field) => field.key).sort()).toEqual(
      channelKeys,
    );
    expect(LoggingToggleFields.map((field) => field.key).sort()).toEqual(
      toggleKeys,
    );
  });

  it("labels every field once", () => {
    const keys = [
      ...LoggingChannelFields.map((field) => field.key),
      ...LoggingToggleFields.map((field) => field.key),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    for (const field of [...LoggingChannelFields, ...LoggingToggleFields]) {
      expect(field.label.length).toBeGreaterThan(0);
    }
  });
});

describe("logging form parsing", () => {
  it("maps an empty channel selection to null and unchecked toggles to false", () => {
    const patch = parseLoggingForm(
      form({
        membersLogChannel: "",
        messageLogChannel: " 723456789012345678 ",
        logMemberJoins: "on",
        ignoredChannels: ["723456789012345678"],
      }),
    );

    expect(patch.membersLogChannel).toBeNull();
    expect(patch.messageLogChannel).toBe("723456789012345678");
    expect(patch.logMemberJoins).toBe(true);
    expect(patch.logMessageEdits).toBe(false);
    expect(patch.ignoredChannels).toEqual(["723456789012345678"]);
  });

  it("submits every toggle so a save cannot keep a stale value", () => {
    const patch = parseLoggingForm(form({}));
    for (const field of LoggingToggleFields) {
      expect(patch[field.key]).toBe(false);
    }
    expect(patch.ignoredChannels).toEqual([]);
  });
});
