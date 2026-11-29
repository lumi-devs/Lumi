import type {
  AudioConfig,
  AudioSavedTrack,
  PrismaClient,
} from "@prisma/client";
import { TTL } from "@lumi/redis";
import type { Redis } from "ioredis";
import { createCacheFacade, createTieredRecordCache } from "../cache.js";

export interface AudioTrackRecord {
  title: string;
  author: string;
  durationMs: number;
  uri: string;
  artworkUrl?: string | null;
}

export function createAudioHelpers(prisma: PrismaClient, redis?: Redis) {
  const cache = createCacheFacade(redis);

  const configCache = createTieredRecordCache<AudioConfig>(cache, {
    prefix: "audio:cfg:",
    positiveTtlMs: TTL.config * 1000,
    negativeTtlMs: 30_000,
    maxEntries: 2_000,
  });

  const savedCache = createTieredRecordCache<AudioSavedTrack[]>(cache, {
    prefix: "audio:saved:",
    positiveTtlMs: TTL.audioSaved * 1000,
    negativeTtlMs: 30_000,
    maxEntries: 2_000,
  });

  const toTrackMetadata = (track: AudioTrackRecord) => ({
    title: track.title,
    author: track.author,
    durationMs: track.durationMs,
    artworkUrl: track.artworkUrl ?? null,
  });

  const loadConfig = async (guildId: string): Promise<AudioConfig> => {
    const existing = await prisma.audioConfig.findUnique({
      where: { guildId },
    });
    return existing ?? prisma.audioConfig.create({ data: { guildId } });
  };

  return {
    async getConfig(guildId: string): Promise<AudioConfig> {
      const cached = await configCache.getOrLoad(guildId, () =>
        loadConfig(guildId),
      );
      return cached ?? loadConfig(guildId);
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
        create: { guildId, ...data },
      });
      await configCache.set(guildId, updated);
      return updated;
    },

    async saveTrack(userId: string, track: AudioTrackRecord) {
      const metadata = toTrackMetadata(track);
      const saved = await prisma.audioSavedTrack.upsert({
        where: { userId_uri: { userId, uri: track.uri } },
        update: { ...metadata, savedAt: new Date() },
        create: { userId, uri: track.uri, ...metadata },
      });
      await savedCache.invalidate(userId);
      return saved;
    },

    async getSavedTracks(userId: string, limit = 50, offset = 0) {
      if (offset === 0 && limit <= 50) {
        const cached = await savedCache.getOrLoad(userId, () =>
          prisma.audioSavedTrack.findMany({
            where: { userId },
            orderBy: { savedAt: "desc" },
            take: 50,
          }),
        );
        return cached ? cached.slice(0, limit) : [];
      }
      return prisma.audioSavedTrack.findMany({
        where: { userId },
        orderBy: { savedAt: "desc" },
        take: limit,
        skip: offset,
      });
    },

    recordHistory(guildId: string, track: AudioTrackRecord, playedBy: string) {
      return prisma.audioHistory.create({
        data: {
          guildId,
          uri: track.uri,
          ...toTrackMetadata(track),
          playedBy,
        },
      });
    },

    getHistory(guildId: string, limit = 20) {
      return prisma.audioHistory.findMany({
        where: { guildId },
        orderBy: { playedAt: "desc" },
        take: limit,
      });
    },
  };
}
