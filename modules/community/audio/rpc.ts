import {
  isSnowflake,
  type ModuleRpcContext,
  type ModuleRpcRoute,
  type ModuleServices,
} from "@lumi/module-kit";
import { z } from "zod";
import { authorizeDashboardActor } from "../../shared/dashboard-auth.js";
import { isJsonRecord } from "../../shared/rpc.js";
import type { AudioManager } from "./lib/manager.js";
import type { GuildVoicePlayer } from "./player.js";
import { type ResolvedQuery, resolveQueryOnline } from "./search.js";

const AudioTrackSchema = z.object({
  id: z.string(),
  title: z.string(),
  author: z.string(),
  durationMs: z.number(),
  uri: z.string(),
  artworkUrl: z.string().optional(),
  source: z.string().optional(),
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
    "seek",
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

export interface AudioRpcDeps {
  getPlayer(guildId: string): GuildVoicePlayer;
  resolveQuery?(
    query: string,
    requester: { id: string; tag: string },
  ): Promise<ResolvedQuery>;
}

function validateGuild(
  guildId: string | undefined,
  services: ModuleServices,
):
  { ok: true; guildId: string } | { ok: false; status: number; error: string } {
  if (!guildId || !isSnowflake(guildId)) {
    return { ok: false, status: 400, error: "Invalid guild ID" };
  }
  if (!services.client?.guilds?.cache?.has(guildId)) {
    return { ok: false, status: 404, error: "Guild not found" };
  }
  return { ok: true, guildId };
}

const DashboardRequester = { id: "dashboard", tag: "Dashboard User" };

async function authorizeActor(
  ctx: ModuleRpcContext,
  services: ModuleServices,
  guildId: string,
  actorId: unknown,
): Promise<boolean> {
  const result = await authorizeDashboardActor(services, guildId, actorId);
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return false;
  }
  return true;
}

export function createAudioRpcRoutes(
  audioManager: AudioManager,
  deps: AudioRpcDeps,
): ModuleRpcRoute<ModuleServices>[] {
  const resolveQuery = deps.resolveQuery ?? resolveQueryOnline;
  const resolveTracks = (query: string): Promise<ResolvedQuery> =>
    resolveQuery(query, DashboardRequester);

  return [
    {
      path: "/api/v1/guilds/:guildId/audio",
      method: "GET",
      async handler(ctx, services) {
        const guildCheck = validateGuild(ctx.params.guildId, services);
        if (!guildCheck.ok) {
          ctx.finish(guildCheck.status, { error: guildCheck.error });
          return;
        }
        const authorized = await authorizeActor(
          ctx,
          services,
          guildCheck.guildId,
          ctx.url.searchParams.get("actorId"),
        );
        if (!authorized) return;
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

        const authorized = await authorizeActor(
          ctx,
          services,
          guildId,
          isJsonRecord(body) ? body.actorId : undefined,
        );
        if (!authorized) return;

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
        const voicePlayer = deps.getPlayer(guildId);

        try {
          switch (action) {
            case "play": {
              if (track) {
                if (!voicePlayer.isConnected()) {
                  ctx.finish(409, {
                    error: "The bot is not connected to a voice channel.",
                  });
                  return;
                }
                queue.enqueue(track);
                await voicePlayer.startIfIdle();
              } else if (query) {
                if (!voicePlayer.isConnected()) {
                  ctx.finish(409, {
                    error: "The bot is not connected to a voice channel.",
                  });
                  return;
                }
                const resolved = await resolveTracks(query);
                if (resolved.tracks.length === 0) {
                  ctx.finish(404, { error: "No results" });
                  return;
                }
                const tracks = resolved.isPlaylist
                  ? resolved.tracks
                  : resolved.tracks.slice(0, 1);
                queue.enqueue(tracks);
                await voicePlayer.startIfIdle();
              } else if (queue.state === "paused") {
                await voicePlayer.resume();
              }
              break;
            }
            case "pause": {
              const paused = await voicePlayer.pause();
              if (!paused) {
                ctx.finish(409, { error: "Audio is not playing." });
                return;
              }
              break;
            }
            case "resume": {
              const resumed = await voicePlayer.resume();
              if (!resumed) {
                ctx.finish(409, { error: "Audio is not paused." });
                return;
              }
              break;
            }
            case "skip": {
              if (!queue.currentTrack && queue.tracks.length === 0) {
                ctx.finish(409, { error: "There is nothing to skip." });
                return;
              }
              await voicePlayer.skip();
              break;
            }
            case "stop": {
              await voicePlayer.stop();
              break;
            }
            case "volume": {
              if (volume === undefined) {
                ctx.finish(400, { error: "Volume is required." });
                return;
              }
              await voicePlayer.setVolume(volume);
              break;
            }
            case "seek": {
              if (position === undefined) {
                ctx.finish(400, { error: "Seek position is required." });
                return;
              }
              const current = queue.currentTrack;
              if (!current || current.durationMs <= 0) {
                ctx.finish(409, { error: "There is no seekable track." });
                return;
              }
              if (position > current.durationMs) {
                ctx.finish(400, {
                  error: "Seek position exceeds the track duration.",
                });
                return;
              }
              await voicePlayer.seek(position);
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
              if (position === undefined) {
                ctx.finish(400, { error: "Position is required." });
                return;
              }
              const next = queue.skipto(position);
              if (!next) {
                ctx.finish(400, { error: "Invalid queue position." });
                return;
              }
              await voicePlayer.playTrack(next);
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
        } catch {
          ctx.finish(500, { error: "Audio control failed." });
          return;
        }

        ctx.finish(200, { ok: true, stats: queue.getStats() });
      },
    },
  ];
}
