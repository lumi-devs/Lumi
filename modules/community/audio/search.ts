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

export interface ResolvedQuery {
  readonly tracks: AudioTrack[];
  readonly isPlaylist: boolean;
  readonly playlistName?: string;
  readonly source?: string;
}

export type LinkProvider = "spotify" | "apple-music" | "deezer" | "tidal";

export interface LinkMetadata {
  readonly title: string;
  readonly artist?: string;
  readonly artworkUrl?: string;
}

const RecCacheTtlMs = 15 * 60 * 1000;
const TrackCacheTtlMs = 10 * 60 * 1000;
const RecCacheSize = 200;
const TrackCacheSize = 1000;
const RecommendationPoolSize = 10;
const RecommendationLimit = 5;
const MaxResolveTracks = 100;
const MetadataTimeoutMs = 5_000;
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

const FallbackSearchPrefixes = ["ytmsearch:", "ytsearch:"] as const;

const LinkProviderLabels: Record<LinkProvider, string> = {
  spotify: "Spotify",
  "apple-music": "Apple Music",
  deezer: "Deezer",
  tidal: "Tidal",
};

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

interface RawResolveOutcome {
  readonly tracks: Track[];
  readonly isPlaylist: boolean;
  readonly playlistName?: string;
  readonly source?: string;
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

function extractOutcome(result: unknown): RawResolveOutcome {
  if (!result || typeof result !== "object") {
    return { tracks: [], isPlaylist: false };
  }
  const { loadType, data } = result as {
    loadType?: string;
    data?: unknown;
  };
  if (loadType === "playlist") {
    const playlist = data as {
      tracks?: Track[];
      playlistInfo?: { name?: string };
    } | null;
    return {
      tracks: playlist?.tracks ?? [],
      isPlaylist: true,
      ...(playlist?.playlistInfo?.name
        ? { playlistName: playlist.playlistInfo.name }
        : {}),
    };
  }
  return { tracks: extractTracks(result), isPlaylist: false };
}

async function resolveDirect(query: string): Promise<RawResolveOutcome> {
  if (!isLavalinkAvailable()) return { tracks: [], isPlaylist: false };
  const node = getShoukakuNode();
  if (!node) return { tracks: [], isPlaylist: false };

  for (const search of buildSearchQueries(query)) {
    try {
      const outcome = extractOutcome(await node.rest.resolve(search));
      if (outcome.tracks.length > 0) return outcome;
    } catch {
      // Try the next source prefix.
    }
  }
  return { tracks: [], isPlaylist: false };
}

/** Identifies streaming links that need a metadata search without LavaSrc. */
export function classifyAudioUrl(url: string): LinkProvider | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "spotify.com" || host.endsWith(".spotify.com")) {
    return "spotify";
  }
  if (host === "music.apple.com") return "apple-music";
  if (host === "deezer.com" || host.endsWith(".deezer.com")) return "deezer";
  if (host === "tidal.com" || host.endsWith(".tidal.com")) return "tidal";
  return null;
}

const HtmlEntities: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&lt;": "<",
  "&gt;": ">",
};

function decodeHtml(value: string): string {
  return value.replace(
    /&(?:amp|quot|#39|lt|gt);/g,
    (entity) => HtmlEntities[entity] ?? entity,
  );
}

function metaContent(html: string, property: string): string | null {
  const name = `(?:property|name)=["']${property}["']`;
  const patterns = [
    new RegExp(`<meta[^>]+${name}[^>]*content="([^"]*)"`, "i"),
    new RegExp(`<meta[^>]+${name}[^>]*content='([^']*)'`, "i"),
    new RegExp(`<meta[^>]+content="([^"]*)"[^>]*${name}`, "i"),
    new RegExp(`<meta[^>]+content='([^']*)'[^>]*${name}`, "i"),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) return decodeHtml(match[1]).trim();
  }
  return null;
}

/** Splits "Song - song by Artist | Spotify" style headings into title/artist. */
export function splitTitleArtist(raw: string): {
  title: string;
  artist?: string;
} {
  const cleaned = raw.replace(/\s*\|\s*[^|]+$/, "").trim();
  const songBy = cleaned.match(/^(.*?)\s+(?:-\s+)?song by\s+(.+)$/i);
  if (songBy?.[1] && songBy[2]) {
    return { title: songBy[1].trim(), artist: songBy[2].trim() };
  }
  const by = cleaned.match(/^(.*?)\s+by\s+(.+)$/i);
  if (by?.[1] && by[2]) return { title: by[1].trim(), artist: by[2].trim() };
  const dash = cleaned.match(/^(.+?)\s+-\s+(.+)$/);
  if (dash?.[1] && dash[2]) {
    return { title: dash[2].trim(), artist: dash[1].trim() };
  }
  return { title: cleaned };
}

/** Reads public OpenGraph metadata from a provider page HTML document. */
export function parseOpenGraphMetadata(html: string): LinkMetadata | null {
  const title = metaContent(html, "og:title");
  if (!title) return null;
  const description = metaContent(html, "og:description");
  const split = splitTitleArtist(title);
  const artworkUrl = metaContent(html, "og:image") ?? undefined;
  const artist = split.artist ?? parseArtistFromDescription(description);
  return {
    title: split.title,
    ...(artist ? { artist } : {}),
    ...(artworkUrl ? { artworkUrl } : {}),
  };
}

function parseArtistFromDescription(description: string | null): string | null {
  if (!description) return null;
  const match = description.match(
    /^[^·]*·\s*(?:song|album|single)\s+by\s+(.+)$/i,
  );
  return match?.[1]?.trim() || null;
}

/** Builds the YouTube search query used to match a streaming-provider link. */
export function buildFallbackSearchQuery(
  metadata: Pick<LinkMetadata, "title" | "artist">,
): string {
  const title = metadata.title.trim();
  const artist = metadata.artist?.trim();
  return artist ? `${artist} ${title}` : title;
}

async function fetchWithTimeout(
  url: string,
  accept: string,
): Promise<Response | null> {
  try {
    const response = await fetch(url, {
      headers: {
        accept,
        "user-agent": "Mozilla/5.0 (compatible; LumiMusic/2.0)",
      },
      signal: AbortSignal.timeout(MetadataTimeoutMs),
    });
    return response.ok ? response : null;
  } catch {
    return null;
  }
}

async function fetchOEmbed(
  endpoint: string,
  url: string,
): Promise<LinkMetadata | null> {
  const response = await fetchWithTimeout(
    `${endpoint}?url=${encodeURIComponent(url)}&format=json`,
    "application/json",
  );
  if (!response) return null;
  try {
    const data = (await response.json()) as {
      title?: unknown;
      author_name?: unknown;
      thumbnail_url?: unknown;
    };
    if (typeof data.title !== "string" || !data.title.trim()) return null;
    const split = splitTitleArtist(data.title);
    const artist =
      typeof data.author_name === "string" && data.author_name.trim()
        ? data.author_name.trim()
        : split.artist;
    return {
      title: split.title,
      ...(artist ? { artist } : {}),
      ...(typeof data.thumbnail_url === "string"
        ? { artworkUrl: data.thumbnail_url }
        : {}),
    };
  } catch {
    return null;
  }
}

async function fetchOpenGraphPage(url: string): Promise<LinkMetadata | null> {
  const response = await fetchWithTimeout(url, "text/html");
  if (!response) return null;
  try {
    return parseOpenGraphMetadata((await response.text()).slice(0, 500_000));
  } catch {
    return null;
  }
}

async function fetchLinkMetadata(
  url: string,
  provider: LinkProvider,
): Promise<LinkMetadata | null> {
  const oEmbedEndpoint =
    provider === "spotify"
      ? "https://open.spotify.com/oembed"
      : provider === "deezer"
        ? "https://api.deezer.com/oembed"
        : null;
  if (oEmbedEndpoint) {
    const oEmbed = await fetchOEmbed(oEmbedEndpoint, url);
    if (oEmbed) {
      if (oEmbed.artist) return oEmbed;
      const page = await fetchOpenGraphPage(url);
      if (page?.artist) return { ...oEmbed, artist: page.artist };
      return page ?? oEmbed;
    }
  }
  return fetchOpenGraphPage(url);
}

async function resolveLinkFallback(
  url: string,
  provider: LinkProvider,
): Promise<RawResolveOutcome> {
  const source = LinkProviderLabels[provider];
  const metadata = await fetchLinkMetadata(url, provider);
  if (!metadata) return { tracks: [], isPlaylist: false, source };

  const query = buildFallbackSearchQuery(metadata);
  if (!query) return { tracks: [], isPlaylist: false, source };

  for (const prefix of FallbackSearchPrefixes) {
    const outcome = await resolveDirect(`${prefix}${query}`);
    if (outcome.tracks.length > 0) {
      return { ...outcome, isPlaylist: false, source };
    }
  }
  return { tracks: [], isPlaylist: false, source };
}

async function resolveOutcome(query: string): Promise<RawResolveOutcome> {
  const direct = await resolveDirect(query);
  if (direct.tracks.length > 0) return direct;
  if (!isUrl(query)) return direct;

  const provider = classifyAudioUrl(query);
  if (!provider) return direct;
  return resolveLinkFallback(query, provider);
}

async function resolveTracks(query: string): Promise<Track[]> {
  return (await resolveOutcome(query)).tracks;
}

function toAudioTrack(
  track: Track,
  requester: TrackRequester,
  fallback?: { author?: string; uri?: string; source?: string },
): AudioTrack {
  const { info } = track;
  return {
    id: `track_${info.sourceName}_${info.identifier}`,
    title: info.title,
    author: info.author || fallback?.author || "Unknown Artist",
    durationMs: info.length || 180_000,
    uri: info.uri || fallback?.uri || "",
    artworkUrl: info.artworkUrl ?? DefaultAlbumArtwork,
    ...(fallback?.source ? { source: fallback.source } : {}),
    requesterId: requester.id,
    requesterTag: requester.tag,
  };
}

function cacheTrack(audioTrack: AudioTrack, track: Track): void {
  setBoundedMap(resolvedLavalinkTracks, audioTrack.id, track, TrackCacheSize);
  if (audioTrack.uri) {
    setBoundedMap(
      resolvedLavalinkTracks,
      audioTrack.uri,
      track,
      TrackCacheSize,
    );
  }
}

function toCachedTrack(track: AudioTrack): CachedTrack {
  return {
    id: track.id,
    title: track.title,
    author: track.author,
    durationMs: track.durationMs,
    uri: track.uri,
    artworkUrl: track.artworkUrl,
    source: track.source,
  };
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

function artistOf(track: Pick<AudioTrack, "author">): string {
  return track.author.replace(/ - Topic$/i, "").trim();
}

function normalizeArtist(value: string): string {
  return value
    .replace(/ - topic$/i, "")
    .trim()
    .toLowerCase();
}

function autoplayRelevance(track: Track, seedArtist: string): number {
  const artist = normalizeArtist(track.info.author ?? "");
  if (!artist || !seedArtist) return 0;
  if (artist === seedArtist) return 3;
  if (artist.includes(seedArtist) || seedArtist.includes(artist)) return 2;
  return 0;
}

function recommendationCacheKey(
  title: string,
  artist: string,
  mode: RecommendationMode,
): string {
  return `${mode}:${normalizeTitle(title)}:${artist.toLowerCase()}`;
}

async function recommendationPool(
  title: string,
  author: string,
  mode: RecommendationMode,
): Promise<readonly Track[]> {
  const artist = artistOf({ author });
  const rootTitle = normalizeTitle(title);
  const cacheKey = recommendationCacheKey(title, artist, mode);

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

/**
 * Resolves a query through Lavalink, returning every track of a playlist (or
 * a single search result) bounded to `limit` entries.
 */
export async function resolveQueryOnline(
  query: string,
  requester: TrackRequester,
  limit = MaxResolveTracks,
): Promise<ResolvedQuery> {
  const trimmed = query.trim();
  if (!trimmed) return { tracks: [], isPlaylist: false };

  const cacheKey = trimmed.toLowerCase();
  const cached = readCache(trackCache, cacheKey);
  if (cached) {
    return {
      tracks: [
        {
          ...cached,
          requesterId: requester.id,
          requesterTag: requester.tag,
        },
      ],
      isPlaylist: false,
    };
  }

  const outcome = await resolveOutcome(trimmed);
  const maxTracks = outcome.isPlaylist ? Math.max(1, limit) : 1;
  const tracks = outcome.tracks.slice(0, maxTracks).map((resolvedTrack) => {
    const audioTrack = toAudioTrack(resolvedTrack, requester, {
      uri: isUrl(trimmed) ? trimmed : undefined,
      source: outcome.source,
    });
    cacheTrack(audioTrack, resolvedTrack);
    return audioTrack;
  });

  const first = tracks[0];
  if (first && !outcome.isPlaylist) {
    setBoundedMap(
      trackCache,
      cacheKey,
      { value: toCachedTrack(first), expiresAt: Date.now() + TrackCacheTtlMs },
      TrackCacheSize,
    );
  }

  return {
    tracks,
    isPlaylist: outcome.isPlaylist,
    ...(outcome.playlistName ? { playlistName: outcome.playlistName } : {}),
    ...(outcome.source ? { source: outcome.source } : {}),
  };
}

/**
 * Picks one new track that continues the current song's vibe. Reuses the
 * bounded recommendation pool so track-end autoplay does not re-run searches.
 */
export async function getAutoplayTrack(
  lastTrack?: AudioTrack | null,
  excludeTitles: readonly string[] = [],
): Promise<AudioTrack | null> {
  if (!lastTrack) return null;

  const artist = artistOf(lastTrack);
  const rootTitle = normalizeTitle(lastTrack.title);
  const excluded = new Set([rootTitle, ...excludeTitles.map(normalizeTitle)]);

  const pickCandidate = (pool: readonly Track[]): Track | undefined => {
    const artist = normalizeArtist(artistOf(lastTrack));
    const ranked = [...pool].sort(
      (left, right) =>
        autoplayRelevance(right, artist) - autoplayRelevance(left, artist),
    );
    return ranked.find((track) => isRecommendable(track, rootTitle, excluded));
  };

  let pool = await recommendationPool(lastTrack.title, artist, "mix");
  let candidate = pickCandidate(pool);
  if (!candidate) {
    // The cached pool is exhausted; refresh it once with fresh searches.
    recCache.delete(recommendationCacheKey(lastTrack.title, artist, "mix"));
    pool = await recommendationPool(lastTrack.title, artist, "mix");
    candidate = pickCandidate(pool);
  }
  if (!candidate) return null;

  const audioTrack = toAudioTrack(
    candidate,
    { id: "autoplay", tag: "AutoPlay 🤖" },
    { author: artist || "Recommended Artist" },
  );
  cacheTrack(audioTrack, candidate);
  return audioTrack;
}

/** Warms the autoplay candidate pool while the current track is still playing. */
export async function prefetchAutoplayPool(
  lastTrack?: AudioTrack | null,
): Promise<void> {
  if (!lastTrack) return;
  await recommendationPool(lastTrack.title, artistOf(lastTrack), "mix");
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
