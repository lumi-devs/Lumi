import { fail } from "@sveltejs/kit";
import {
  requireGuildForm,
  requireGuildId,
  requireSession,
} from "#lib/server/auth.js";
import { getGuildAudioStats, sendGuildAudioControl } from "#lib/server/rpc.js";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async (event) => {
  const guildId = await requireGuildId(event);
  const { userId } = requireSession(event);
  const result = await getGuildAudioStats(guildId, userId);

  return {
    stats: result.ok ? result.data.stats : null,
    rpcError: !result.ok ? result.error : null,
  };
};

export const actions: Actions = {
  play: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const query = data.get("query")?.toString().trim();
    if (!query) {
      return fail(400, { error: "Track query or URL is required" });
    }

    const res = await sendGuildAudioControl(guildId, userId, {
      action: "play",
      query,
    });
    if (!res.ok) {
      return fail(500, { error: res.error });
    }
    return { success: true };
  },

  pause: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    const res = await sendGuildAudioControl(guildId, userId, {
      action: "pause",
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  resume: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    const res = await sendGuildAudioControl(guildId, userId, {
      action: "resume",
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  skip: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    const res = await sendGuildAudioControl(guildId, userId, {
      action: "skip",
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  skipto: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const position = Number.parseInt(
      data.get("position")?.toString() ?? "",
      10,
    );
    if (!Number.isInteger(position) || position < 1) {
      return fail(400, { error: "Choose a queue position to play." });
    }
    const res = await sendGuildAudioControl(guildId, userId, {
      action: "skipto",
      position,
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  stop: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    const res = await sendGuildAudioControl(guildId, userId, {
      action: "stop",
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  volume: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const rawVolume = data.get("volume")?.toString() ?? "100";
    const volume = Math.max(
      0,
      Math.min(100, Number.parseInt(rawVolume, 10) || 100),
    );

    const res = await sendGuildAudioControl(guildId, userId, {
      action: "volume",
      volume,
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  loop: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const rawMode = data.get("loopMode")?.toString();
    const loopMode =
      rawMode === "track" || rawMode === "queue" || rawMode === "off"
        ? rawMode
        : "off";

    const res = await sendGuildAudioControl(guildId, userId, {
      action: "loop",
      loopMode,
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  shuffle: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    const res = await sendGuildAudioControl(guildId, userId, {
      action: "shuffle",
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  clear: async (event) => {
    const { guildId, userId } = await requireGuildForm(event);
    const res = await sendGuildAudioControl(guildId, userId, {
      action: "clear",
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },

  remove: async (event) => {
    const { guildId, userId, data } = await requireGuildForm(event);
    const position = Number.parseInt(
      data.get("position")?.toString() ?? "",
      10,
    );
    if (!Number.isInteger(position) || position < 0) {
      return fail(400, { error: "Choose a track to remove from the queue." });
    }

    const res = await sendGuildAudioControl(guildId, userId, {
      action: "remove",
      position,
    });
    if (!res.ok) return fail(500, { error: res.error });
    return { success: true };
  },
};
