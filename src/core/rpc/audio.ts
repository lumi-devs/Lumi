import type { IncomingMessage, ServerResponse } from "node:http";
import type { AudioManager } from "@lumi/audio";
import { z } from "zod";
import { resolveTrack } from "../../../modules/community/audio/search.js";
import {
  createResponseFinisher,
  decodePathPart,
  isAuthorized,
  parseUrl,
  readJsonBody,
} from "./shared.js";

export interface AudioRouteOptions {
  audioManager: AudioManager;
  token: string | undefined;
}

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

export function createAudioHandler(
  options: AudioRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { audioManager, token } = options;

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const startedAt = performance.now();
    const url = parseUrl(req);
    const respond = createResponseFinisher(req, res, url.pathname, startedAt);

    if (!isAuthorized(req, token)) {
      respond(401, { error: "Unauthorized" });
      return;
    }

    const segments = url.pathname.split("/").filter(Boolean);
    // Path pattern: /api/v1/guilds/:guildId/audio [ /control ]
    if (
      segments.length < 4 ||
      segments[0] !== "api" ||
      segments[1] !== "v1" ||
      segments[2] !== "guilds"
    ) {
      respond(404, { error: "Not Found" });
      return;
    }

    const rawGuildId = segments[3];
    const guildId = rawGuildId ? decodePathPart(rawGuildId) : null;
    if (!guildId) {
      respond(400, { error: "Invalid guild ID" });
      return;
    }

    const subPath = segments[4];

    // GET /api/v1/guilds/:guildId/audio
    if (req.method === "GET" && subPath === "audio" && segments.length === 5) {
      const queue = audioManager.getQueue(guildId);
      const stats = queue ? queue.getStats() : null;
      respond(200, { ok: true, stats });
      return;
    }

    // POST /api/v1/guilds/:guildId/audio/control
    if (
      req.method === "POST" &&
      subPath === "audio" &&
      segments[5] === "control" &&
      segments.length === 6
    ) {
      const body = await readJsonBody(req);
      const parsed = AudioControlSchema.safeParse(body);
      if (!parsed.success) {
        respond(400, { error: "Invalid payload", issues: parsed.error.issues });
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

      respond(200, { ok: true, stats: queue.getStats() });
      return;
    }

    respond(404, { error: "Route not found" });
  };
}
