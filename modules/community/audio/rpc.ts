import type { ModuleRpcRoute, ModuleServices } from "@lumi/module-kit";
import { z } from "zod";
import type { AudioManager } from "./lib/manager.js";
import { resolveTrack } from "./search.js";

const AudioTrackSchema = z.object({
  id: z.string(),
  title: z.string(),
  author: z.string(),
  durationMs: z.number(),
  uri: z.string(),
  artworkUrl: z.string().optional(),
  requesterId: z.string(),
  requesterTag: z.string(),
});

const AudioControlSchema = z.object({
  action: z.enum([
    "play",
    "pause",
    "resume",
    "skip",
    "skipto",
    "stop",
    "volume",
    "loop",
    "shuffle",
    "clear",
    "move",
    "remove",
  ]),
  volume: z.number().int().min(0).max(100).optional(),
  loopMode: z.enum(["off", "track", "queue"]).optional(),
  query: z.string().optional(),
  track: AudioTrackSchema.optional(),
  position: z.number().int().min(0).optional(),
  fromIndex: z.number().int().min(0).optional(),
  toIndex: z.number().int().min(0).optional(),
  removeIndices: z.array(z.number().int().min(0)).optional(),
});

export type ValidatedAudioControl = z.infer<typeof AudioControlSchema>;

const GuildSnowflakeRegex = /^\d{17,20}$/;

function validateGuild(
  guildId: string | undefined,
  services: ModuleServices,
):
  { ok: true; guildId: string } | { ok: false; status: number; error: string } {
  if (!guildId || !GuildSnowflakeRegex.test(guildId)) {
    return { ok: false, status: 400, error: "Invalid guild ID" };
  }
  if (!services.client?.guilds?.cache?.has(guildId)) {
    return { ok: false, status: 404, error: "Guild not found" };
  }
  return { ok: true, guildId };
}

export function createAudioRpcRoutes(
  audioManager: AudioManager,
): ModuleRpcRoute<ModuleServices>[] {
  return [
    {
      path: "/api/v1/guilds/:guildId/audio",
      method: "GET",
      handler(ctx, services) {
        const guildCheck = validateGuild(ctx.params.guildId, services);
        if (!guildCheck.ok) {
          ctx.finish(guildCheck.status, { error: guildCheck.error });
          return;
        }
        const queue = audioManager.getQueue(guildCheck.guildId);
        const stats = queue ? queue.getStats() : null;
        ctx.finish(200, { ok: true, stats });
      },
    },
    {
      path: "/api/v1/guilds/:guildId/audio/control",
      method: "POST",
      async handler(ctx, services) {
        const guildCheck = validateGuild(ctx.params.guildId, services);
        if (!guildCheck.ok) {
          ctx.finish(guildCheck.status, { error: guildCheck.error });
          return;
        }
        const guildId = guildCheck.guildId;

        let body: unknown;
        try {
          body = await ctx.readJsonBody();
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (message === "Body too large") {
            ctx.finish(413, { error: "Payload too large" });
          } else if (message === "Body read timeout") {
            ctx.finish(408, { error: "Request timeout" });
          } else {
            ctx.finish(400, { error: "Invalid JSON body" });
          }
          return;
        }

        const parsed = AudioControlSchema.safeParse(body);
        if (!parsed.success) {
          ctx.finish(400, {
            error: "Invalid payload",
            issues: parsed.error.issues,
          });
          return;
        }

        const {
          action,
          volume,
          loopMode,
          query,
          track,
          position,
          fromIndex,
          toIndex,
          removeIndices,
        } = parsed.data;
        const queue = audioManager.getOrCreateQueue(guildId);

        switch (action) {
          case "play": {
            if (track) {
              queue.enqueue(track);
            } else if (query) {
              const resolved = resolveTrack(query, {
                id: "dashboard",
                tag: "Dashboard User",
              });
              queue.enqueue(resolved);
            } else if (queue.state === "paused") {
              queue.resume();
            }
            break;
          }
          case "pause": {
            queue.pause();
            break;
          }
          case "resume": {
            queue.resume();
            break;
          }
          case "skip": {
            queue.skip();
            break;
          }
          case "stop": {
            queue.stop();
            break;
          }
          case "volume": {
            if (volume !== undefined) {
              queue.setVolume(volume);
            }
            break;
          }
          case "loop": {
            if (loopMode !== undefined) {
              queue.setLoopMode(loopMode);
            }
            break;
          }
          case "shuffle": {
            queue.shuffle();
            break;
          }
          case "clear": {
            queue.clear();
            break;
          }
          case "skipto": {
            if (position !== undefined) {
              queue.skipto(position);
            }
            break;
          }
          case "move": {
            if (fromIndex !== undefined && toIndex !== undefined) {
              queue.move(fromIndex, toIndex);
            }
            break;
          }
          case "remove": {
            if (removeIndices && removeIndices.length > 0) {
              queue.remove(removeIndices);
            } else if (position !== undefined) {
              queue.remove(position);
            }
            break;
          }
        }

        ctx.finish(200, { ok: true, stats: queue.getStats() });
      },
    },
  ];
}
