import type { Track } from "shoukaku";
import { DefaultAlbumArtwork } from "./constants.js";
import { getShoukakuNode, isLavalinkAvailable } from "./lavalink.js";
import { calculateTitleSimilarity, normalizeTitle } from "./lib/dsp.js";
import type { AudioTrack } from "./lib/types.js";

export type RecommendationMode = "artist" | "mix";

export interface TrackRequester {
  readonly id: string;
  readonly tag: string;
}

const RecCacheTtlMs = 15 * 60 * 1000;
const TrackCacheTtlMs = 10 * 60 * 1000;
const RecCacheSize = 200;
const TrackCacheSize = 1000;
const RecommendationPoolSize = 10;
const RecommendationLimit = 5;
const MinTrackMs = 45_000;
const MaxTrackMs = 12 * 60_000;
const DuplicateScore = 0.7;

const NonSongPattern =
  /\b(?:1|10)[\s-]?hour\b|\bloop(?:ed)?\b|\bpodcast\b|\breaction\b/i;

const SearchPrefixes = [
  "ytmsearch:",
  "ytsearch:",
  "spsearch:",
  "scsearch:",
] as const;

const UrlSourceAuthors: ReadonlyArray<readonly [string, string]> = [
  ["spotify.com", "Spotify"],
  ["soundcloud.com", "SoundCloud"],
  ["bandcamp.com", "Bandcamp"],
  ["deezer.com", "Deezer"],
  ["youtube.com", "YouTube"],
  ["youtu.be", "YouTube"],
];

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

type CachedTrack = Omit<AudioTrack, "requesterId" | "requesterTag">;

const recCache = new Map<string, CacheEntry<readonly Track[]>>();
const trackCache = new Map<string, CacheEntry<CachedTrack>>();

/** Lavalink tracks kept in memory so playback never resolves the same query twice. */
export const resolvedLavalinkTracks = new Map<string, Track>();

function setBoundedMap<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
): void {
  if (map.size >= maxSize && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function readCache<T>(
  map: Map<string, CacheEntry<T>>,
  key: string,
): T | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function isUrl(query: string): boolean {
  return /^https?:\/\//i.test(query);
}

function isSearchQuery(query: string): boolean {
  const lower = query.toLowerCase();
  return SearchPrefixes.some((prefix) => lower.startsWith(prefix));
}

/** Expands a bare query into one search per supported source prefix. */
export function buildSearchQueries(query: string): readonly string[] {
  if (isUrl(query) || isSearchQuery(query)) return [query];
  return SearchPrefixes.map((prefix) => `${prefix}${query}`);
}

/** Flattens the track, search, and playlist shapes returned by Lavalink. */
function extractTracks(result: unknown): Track[] {
  if (!result || typeof result !== "object" || !("data" in result)) return [];
  const { data } = result as { data: unknown };
  if (Array.isArray(data)) return data as Track[];
  if (!data || typeof data !== "object") return [];
  if ("tracks" in data) {
    const { tracks } = data as { tracks?: Track[] };
    return tracks ?? [];
  }
  if ("encoded" in data) return [data as Track];
  return [];
}

async function resolveTracks(query: string): Promise<Track[]> {
  if (!isLavalinkAvailable()) return [];
  const node = getShoukakuNode();
  if (!node) return [];

  for (const search of buildSearchQueries(query)) {
    try {
      const tracks = extractTracks(await node.rest.resolve(search));
      if (tracks.length > 0) return tracks;
    } catch {
      // Try the next source prefix.
    }
  }
  return [];
}

function toAudioTrack(
  track: Track,
  requester: TrackRequester,
  fallback?: { author?: string; uri?: string },
): AudioTrack {
  const { info } = track;
  return {
    id: `track_${info.sourceName}_${info.identifier}`,
    title: info.title,
    author: info.author || fallback?.author || "Unknown Artist",
    durationMs: info.length || 180_000,
    uri: info.uri || fallback?.uri || "",
    artworkUrl: info.artworkUrl ?? DefaultAlbumArtwork,
    requesterId: requester.id,
    requesterTag: requester.tag,
  };
}

function cacheTrack(audioTrack: AudioTrack, track: Track): void {
  setBoundedMap(
    resolvedLavalinkTracks,
    audioTrack.id,
    track,
    TrackCacheSize,
  );
  if (audioTrack.uri) {
    setBoundedMap(
      resolvedLavalinkTracks,
      audioTrack.uri,
      track,
      TrackCacheSize,
    );
  }
}

function isRecommendable(
  track: Track,
  rootTitle: string,
  seen: ReadonlySet<string>,
): boolean {
  const { title, length, isStream } = track.info;
  if (!title || isStream) return false;
  if (!length || length < MinTrackMs || length > MaxTrackMs) return false;
  if (NonSongPattern.test(title)) return false;

  const normalized = normalizeTitle(title);
  if (!normalized || seen.has(normalized)) return false;
  return (
    !rootTitle ||
    calculateTitleSimilarity(normalized, rootTitle) < DuplicateScore
  );
}

function recommendationQueries(
  title: string,
  artist: string,
  mode: RecommendationMode,
): readonly string[] {
  if (mode === "artist") {
    return [
      `ytmsearch:${artist} top tracks`,
      `ytsearch:${artist} songs`,
      `scsearch:${artist}`,
    ];
  }
  return [
    `ytmsearch:${artist} ${title}`,
    `ytsearch:${artist} ${title}`,
    `ytmsearch:${artist} radio`,
    `scsearch:${artist} ${title}`,
  ];
}

async function recommendationPool(
  title: string,
  author: string,
  mode: RecommendationMode,
): Promise<readonly Track[]> {
  const artist = author.replace(/ - Topic$/i, "").trim();
  const rootTitle = normalizeTitle(title);
  const cacheKey = `${mode}:${rootTitle}:${artist.toLowerCase()}`;

  const cached = readCache(recCache, cacheKey);
  if (cached) return cached;

  const seen = new Set<string>(rootTitle ? [rootTitle] : []);
  const pool: Track[] = [];

  for (const query of recommendationQueries(title, artist, mode)) {
    for (const track of await resolveTracks(query)) {
      if (!isRecommendable(track, rootTitle, seen)) continue;
      seen.add(normalizeTitle(track.info.title));
      pool.push(track);
      if (pool.length >= RecommendationPoolSize) break;
    }
    if (pool.length >= RecommendationPoolSize) break;
  }

  if (pool.length > 0) {
    setBoundedMap(
      recCache,
      cacheKey,
      { value: pool, expiresAt: Date.now() + RecCacheTtlMs },
      RecCacheSize,
    );
  }
  return pool;
}

/**
 * Returns ready-to-queue tracks near the given song, skipping anything the
 * caller already has queued or played.
 */
export async function getRecommendedTracks(
  title: string,
  author: string,
  mode: RecommendationMode,
  requester: TrackRequester,
  excludeTitles: readonly string[] = [],
): Promise<AudioTrack[]> {
  const pool = await recommendationPool(title, author, mode);
  const excluded = new Set(excludeTitles.map(normalizeTitle));

  return pool
    .filter((track) => !excluded.has(normalizeTitle(track.info.title)))
    .slice(0, RecommendationLimit)
    .map((track) => {
      const audioTrack = toAudioTrack(track, requester);
      cacheTrack(audioTrack, track);
      return audioTrack;
    });
}

/** Resolves a query through Lavalink, returning null when nothing matches. */
export async function resolveTrackOnline(
  query: string,
  requester: TrackRequester,
): Promise<AudioTrack | null> {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const cacheKey = trimmed.toLowerCase();
  const cached = readCache(trackCache, cacheKey);
  if (cached) {
    return {
      ...cached,
      requesterId: requester.id,
      requesterTag: requester.tag,
    };
  }

  const [resolvedTrack] = await resolveTracks(trimmed);
  if (!resolvedTrack) return null;

  const audioTrack = toAudioTrack(resolvedTrack, requester, {
    uri: isUrl(trimmed) ? trimmed : undefined,
  });
  cacheTrack(audioTrack, resolvedTrack);
  setBoundedMap(
    trackCache,
    cacheKey,
    {
      value: {
        id: audioTrack.id,
        title: audioTrack.title,
        author: audioTrack.author,
        durationMs: audioTrack.durationMs,
        uri: audioTrack.uri,
        artworkUrl: audioTrack.artworkUrl,
      },
      expiresAt: Date.now() + TrackCacheTtlMs,
    },
    TrackCacheSize,
  );
  return audioTrack;
}

/** Picks one new track that continues the current song's vibe. */
export async function getAutoplayTrack(
  lastTrack?: AudioTrack | null,
  excludeTitles: readonly string[] = [],
): Promise<AudioTrack | null> {
  if (!lastTrack) return null;

  const artist = lastTrack.author.replace(/ - Topic$/i, "").trim();
  const rootTitle = normalizeTitle(lastTrack.title);
  const excluded = new Set([
    rootTitle,
    ...excludeTitles.map(normalizeTitle),
  ]);

  for (const query of recommendationQueries(
    lastTrack.title,
    artist,
    "mix",
  )) {
    const tracks = await resolveTracks(query);
    const candidate = tracks.find((track) =>
      isRecommendable(track, rootTitle, excluded),
    );
    if (!candidate) continue;

    const audioTrack = toAudioTrack(
      candidate,
      { id: "autoplay", tag: "AutoPlay 🤖" },
      { author: artist || "Recommended Artist" },
    );
    cacheTrack(audioTrack, candidate);
    return audioTrack;
  }
  return null;
}

/** Builds a best-effort track for callers that cannot await a Lavalink lookup. */
export function resolveTrack(
  query: string,
  requester: TrackRequester,
): AudioTrack {
  const trimmed = query.trim();
  const url = isUrl(trimmed);

  let title = trimmed;
  let author = "Audio";

  if (url) {
    author =
      UrlSourceAuthors.find(([domain]) => trimmed.includes(domain))?.[1] ??
      "Audio";
  } else if (trimmed.includes(" - ")) {
    const parts = trimmed.split(" - ");
    author = parts[0]?.trim() || "Unknown Artist";
    title = parts.slice(1).join(" - ").trim() || trimmed;
  }

  return {
    id: `track_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title,
    author,
    durationMs: 210_000,
    uri: trimmed,
    artworkUrl: DefaultAlbumArtwork,
    requesterId: requester.id,
    requesterTag: requester.tag,
  };
}
