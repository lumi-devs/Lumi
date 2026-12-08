import type { Track } from "shoukaku";
import { DefaultAlbumArtwork } from "./constants.js";
import { getShoukakuNode, isLavalinkAvailable } from "./lavalink.js";
import { calculateTitleSimilarity, normalizeTitle } from "./lib/dsp.js";
import type { AudioTrack } from "./lib/types.js";

const recCache = new Map<string, { queries: string[]; expiresAt: number }>();
const REC_CACHE_TTL_MS = 15 * 60 * 1000;

function decodeHtml(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

interface JioSaavnSongPayload {
  readonly id?: string;
  readonly name?: string;
  readonly duration?: number | string;
  readonly artists?: {
    readonly primary?: readonly { readonly name?: string }[];
  };
  readonly image?: readonly { readonly url?: string }[];
  readonly downloadUrl?: readonly {
    readonly quality?: string;
    readonly url?: string;
  }[];
}

async function resolveJioSaavnTrack(
  query: string,
  requester: { id: string; tag: string },
): Promise<AudioTrack | null> {
  const trimmed = query.trim();
  const isUrl = /^https?:\/\/(?:www\.)?jiosaavn\.com\//i.test(trimmed);
  const cleanQuery = query.replace(/^saavn:/i, "").trim();

  try {
    const endpoint = isUrl
      ? `https://saavn.sumit.co/api/songs?link=${encodeURIComponent(trimmed)}`
      : `https://saavn.sumit.co/api/search/songs?query=${encodeURIComponent(cleanQuery)}`;
    const res = await fetch(endpoint, {
      headers: { "User-Agent": "LumiMusicBot/2.0" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;

    const payload = (await res.json()) as {
      data?: JioSaavnSongPayload[] | { results?: JioSaavnSongPayload[] };
    };
    const song = Array.isArray(payload.data)
      ? payload.data[0]
      : payload.data?.results?.[0];
    if (!song?.name) return null;

    const stream =
      song.downloadUrl?.find((d) => d.quality === "320kbps")?.url ??
      song.downloadUrl?.slice(-1)[0]?.url;
    if (!stream) return null;

    const author =
      song.artists?.primary
        ?.map((a) => a.name)
        .filter(Boolean)
        .join(", ") || "JioSaavn Artist";
    const durationSec =
      typeof song.duration === "number"
        ? song.duration
        : Number(song.duration || 180);

    return {
      id: `saavn_${song.id || Date.now()}`,
      title: decodeHtml(song.name),
      author: decodeHtml(author),
      durationMs: durationSec * 1000,
      uri: stream,
      artworkUrl: song.image?.slice(-1)[0]?.url ?? DefaultAlbumArtwork,
      requesterId: requester.id,
      requesterTag: requester.tag,
    };
  } catch {
    return null;
  }
}

const NON_SONG_TERMS = ["1 hour", "10 hour", "loop", "podcast", "reaction"];
const SEARCH_PREFIXES = [
  "ytmsearch:",
  "ytsearch:",
  "spsearch:",
  "scsearch:",
] as const;
const URL_SOURCE_AUTHORS: readonly [string, string][] = [
  ["spotify.com", "Spotify"],
  ["soundcloud.com", "SoundCloud"],
  ["bandcamp.com", "Bandcamp"],
  ["deezer.com", "Deezer"],
  ["youtube.com", "YouTube"],
  ["youtu.be", "YouTube"],
];

const trackCache = new Map<
  string,
  { track: Omit<AudioTrack, "requesterId" | "requesterTag">; expiresAt: number }
>();
const TRACK_CACHE_TTL_MS = 10 * 60 * 1000;
export const resolvedLavalinkTracks = new Map<string, Track>();

function setBoundedMap<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
): void {
  if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function isJioSaavnQuery(trimmed: string): boolean {
  return (
    trimmed.startsWith("saavn:") ||
    /^https?:\/\/(?:www\.)?jiosaavn\.com\//i.test(trimmed)
  );
}

function extractResolvedTracks(res: unknown): Track[] {
  if (!res || typeof res !== "object" || !("data" in res)) return [];
  const { data } = res as { data: unknown };
  if (Array.isArray(data)) return data as Track[];
  if (data && typeof data === "object" && "encoded" in data) {
    return [data as Track];
  }
  return [];
}

async function resolveLavalinkTracks(trimmed: string): Promise<Track[]> {
  if (!isLavalinkAvailable()) return [];
  const node = getShoukakuNode();
  if (!node) return [];

  const isUrl = /^https?:\/\//i.test(trimmed);
  const hasPrefix =
    !isUrl &&
    SEARCH_PREFIXES.some((prefix) => trimmed.toLowerCase().startsWith(prefix));
  const searches =
    isUrl || hasPrefix
      ? [trimmed]
      : SEARCH_PREFIXES.map((prefix) => `${prefix}${trimmed}`);

  for (const s of searches) {
    try {
      const tracks = extractResolvedTracks(await node.rest.resolve(s));
      if (tracks.length > 0) return tracks;
    } catch {
      // Try next search prefix
    }
  }
  return [];
}

function toAudioTrack(
  track: Track,
  requester: { id: string; tag: string },
  options?: { id?: string; defaultAuthor?: string; fallbackUri?: string },
): AudioTrack {
  return {
    id: options?.id ?? `track_${track.info.identifier || Date.now()}`,
    title: track.info.title,
    author: track.info.author || options?.defaultAuthor || "Unknown Artist",
    durationMs: track.info.length || 180_000,
    uri: track.info.uri || options?.fallbackUri || "",
    artworkUrl: track.info.artworkUrl ?? DefaultAlbumArtwork,
    requesterId: requester.id,
    requesterTag: requester.tag,
  };
}

function cacheLavalinkTrack(audioTrack: AudioTrack, track: Track): void {
  setBoundedMap(resolvedLavalinkTracks, audioTrack.id, track, 1000);
  if (audioTrack.uri) {
    setBoundedMap(resolvedLavalinkTracks, audioTrack.uri, track, 1000);
  }
}

function isValidRecommendation(
  track: Track,
  rootTitle: string,
  seen?: Set<string>,
): boolean {
  if (!track?.info?.title) return false;
  const dur = track.info.length;
  if (dur && (dur < 45_000 || dur > 720_000)) return false;

  const lower = track.info.title.toLowerCase();
  if (NON_SONG_TERMS.some((term) => lower.includes(term))) return false;

  const norm = normalizeTitle(track.info.title);
  if (!norm || seen?.has(norm)) return false;
  if (rootTitle && calculateTitleSimilarity(norm, rootTitle) >= 0.7) {
    return false;
  }
  return true;
}

export async function getMusicRecommendations(
  title: string,
  author: string,
  mode: "artist" | "mix" = "mix",
): Promise<string[]> {
  const cleanAuthor = author.replace(/ - Topic$/i, "").trim();
  const rootTitle = normalizeTitle(title);
  const cacheKey = `${mode}:${rootTitle}:${cleanAuthor.toLowerCase()}`;
  const now = Date.now();
  const cached = recCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.queries;

  if (!isLavalinkAvailable()) return [];
  const node = getShoukakuNode();
  if (!node) return [];

  const queries =
    mode === "artist"
      ? [
          `ytmsearch:${cleanAuthor} top tracks`,
          `ytsearch:${cleanAuthor} songs`,
          `scsearch:${cleanAuthor}`,
        ]
      : [
          `ytmsearch:${cleanAuthor} ${title}`,
          `ytsearch:${cleanAuthor} ${title}`,
          `ytmsearch:${cleanAuthor} radio`,
          `scsearch:${cleanAuthor} ${title}`,
        ];

  const recommended: string[] = [];
  const seen = new Set<string>(rootTitle ? [rootTitle] : []);

  for (const q of queries) {
    try {
      const tracks = extractResolvedTracks(await node.rest.resolve(q));
      for (const t of tracks) {
        if (!isValidRecommendation(t, rootTitle, seen)) continue;
        seen.add(normalizeTitle(t.info.title));
        recommended.push(
          `${t.info.title} ${t.info.author || cleanAuthor}`.trim(),
        );
        if (recommended.length >= 5) break;
      }
    } catch {
      // Try next query
    }
    if (recommended.length >= 5) break;
  }

  if (recommended.length > 0) {
    setBoundedMap(
      recCache,
      cacheKey,
      { queries: recommended, expiresAt: now + REC_CACHE_TTL_MS },
      200,
    );
  }

  return recommended;
}

export async function resolveTrackOnline(
  query: string,
  requester: { id: string; tag: string },
): Promise<AudioTrack> {
  const trimmed = query.trim();
  const cacheKey = trimmed.toLowerCase();
  const now = Date.now();
  const cached = trackCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return {
      ...cached.track,
      requesterId: requester.id,
      requesterTag: requester.tag,
    };
  }

  if (isJioSaavnQuery(trimmed)) {
    const saavnTrack = await resolveJioSaavnTrack(trimmed, requester);
    if (saavnTrack) return saavnTrack;
  }

  const tracks = await resolveLavalinkTracks(trimmed);
  const resolvedTrack = tracks[0];
  if (!resolvedTrack) {
    return resolveTrack(query, requester);
  }

  const resolved = toAudioTrack(resolvedTrack, requester, {
    fallbackUri: trimmed,
  });
  cacheLavalinkTrack(resolved, resolvedTrack);
  setBoundedMap(
    trackCache,
    cacheKey,
    { track: resolved, expiresAt: now + TRACK_CACHE_TTL_MS },
    500,
  );
  return resolved;
}

export async function getAutoplayTrack(
  lastTrack?: AudioTrack | null,
): Promise<AudioTrack | null> {
  if (!lastTrack || !isLavalinkAvailable()) return null;
  const node = getShoukakuNode();
  if (!node) return null;

  const cleanAuthor = lastTrack.author.replace(/ - Topic$/i, "").trim();
  const rootTitle = normalizeTitle(lastTrack.title);
  const queries = [
    `ytmsearch:${cleanAuthor} ${lastTrack.title}`,
    `ytmsearch:${cleanAuthor} radio`,
    `ytmsearch:${cleanAuthor} top tracks`,
    `ytsearch:${cleanAuthor} songs`,
  ];

  for (const q of queries) {
    try {
      const tracks = extractResolvedTracks(await node.rest.resolve(q));
      const candidate = tracks.find((t) => isValidRecommendation(t, rootTitle));
      if (!candidate) continue;

      const autoTrack = toAudioTrack(
        candidate,
        { id: "autoplay", tag: "AutoPlay 🤖" },
        {
          defaultAuthor: "Recommended Artist",
          fallbackUri: `https://www.youtube.com/watch?v=${candidate.info.identifier}`,
        },
      );
      cacheLavalinkTrack(autoTrack, candidate);
      return autoTrack;
    } catch {
      // Try next recommendation query
    }
  }

  return null;
}

export function resolveTrack(
  query: string,
  requester: { id: string; tag: string },
): AudioTrack {
  const trimmed = query.trim();
  const isUrl = /^https?:\/\//i.test(trimmed);

  let title = trimmed;
  let author = "Audio";

  if (isUrl) {
    author =
      URL_SOURCE_AUTHORS.find(([domain]) => trimmed.includes(domain))?.[1] ??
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
