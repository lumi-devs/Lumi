import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { createKeys, TTL } from "@lumi/redis";

export interface AudioTrackRecord {
  id?: string;
  title: string;
  author: string;
  durationMs: number;
  uri: string;
  artworkUrl?: string | null;
}

export function createAudioHelpers(prisma: PrismaClient, redis?: Redis) {
  const keys = createKeys();

  return {
    async getConfig(guildId: string) {
      if (redis) {
        const cached = await redis.get(keys.guildConfig(guildId, "audio"));
        if (cached) {
          try {
            return JSON.parse(cached);
          } catch {}
        }
      }

      let config = await prisma.audioConfig.findUnique({
        where: { guildId },
      });

      if (!config) {
        config = await prisma.audioConfig.create({
          data: { guildId },
        });
      }

      if (redis) {
        await redis.set(
          keys.guildConfig(guildId, "audio"),
          JSON.stringify(config),
          "EX",
          TTL.config,
        );
      }

      return config;
    },

    async updateConfig(
      guildId: string,
      data: {
        defaultVolume?: number;
        maxQueueLength?: number;
        djRoleId?: string | null;
        autoDisconnectDelaySec?: number;
        defaultLoopMode?: string;
        autoplay?: boolean;
        activeFilter?: string;
      },
    ) {
      const updated = await prisma.audioConfig.upsert({
        where: { guildId },
        update: data,
        create: {
          guildId,
          ...data,
        },
      });

      if (redis) {
        await redis.set(
          keys.guildConfig(guildId, "audio"),
          JSON.stringify(updated),
          "EX",
          TTL.config,
        );
      }

      return updated;
    },

    async saveTrack(userId: string, track: AudioTrackRecord) {
      const saved = await prisma.audioSavedTrack.upsert({
        where: {
          userId_uri: {
            userId,
            uri: track.uri,
          },
        },
        update: {
          title: track.title,
          author: track.author,
          durationMs: track.durationMs,
          artworkUrl: track.artworkUrl ?? null,
          savedAt: new Date(),
        },
        create: {
          userId,
          title: track.title,
          author: track.author,
          durationMs: track.durationMs,
          uri: track.uri,
          artworkUrl: track.artworkUrl ?? null,
        },
      });

      if (redis) {
        await redis.del(keys.audioSaved(userId));
      }

      return saved;
    },

    async getSavedTracks(userId: string, limit = 50, offset = 0) {
      if (redis && offset === 0 && limit <= 50) {
        const cached = await redis.get(keys.audioSaved(userId));
        if (cached) {
          try {
            return JSON.parse(cached);
          } catch {}
        }
      }

      const tracks = await prisma.audioSavedTrack.findMany({
        where: { userId },
        orderBy: { savedAt: "desc" },
        take: limit,
        skip: offset,
      });

      if (redis && offset === 0 && limit <= 50) {
        await redis.set(
          keys.audioSaved(userId),
          JSON.stringify(tracks),
          "EX",
          TTL.audioSaved,
        );
      }

      return tracks;
    },

    async removeSavedTrack(userId: string, uri: string) {
      const deleted = await prisma.audioSavedTrack.deleteMany({
        where: { userId, uri },
      });

      if (redis) {
        await redis.del(keys.audioSaved(userId));
      }

      return deleted.count > 0;
    },

    async recordHistory(
      guildId: string,
      track: AudioTrackRecord,
      playedBy: string,
    ) {
      return prisma.audioHistory.create({
        data: {
          guildId,
          title: track.title,
          author: track.author,
          durationMs: track.durationMs,
          uri: track.uri,
          artworkUrl: track.artworkUrl ?? null,
          playedBy,
        },
      });
    },

    async getHistory(guildId: string, limit = 20) {
      return prisma.audioHistory.findMany({
        where: { guildId },
        orderBy: { playedAt: "desc" },
        take: limit,
      });
    },
  };
}
