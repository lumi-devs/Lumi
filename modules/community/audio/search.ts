import { calculateTitleSimilarity, normalizeTitle, type AudioTrack } from "@lumi/audio";
import { DefaultAlbumArtwork } from "./constants.js";
import { getShoukakuNode, isLavalinkAvailable } from "./lavalink.js";
import { resolveJioSaavnTrack } from "./jiosaavn.js";

const SEARCH_PREFIXES = [
  "ytmsearch:",
  "ytsearch:",
  "scsearch:",
  "bcsearch:",
  "spsearch:",
  "dzsearch:",
] as const;
const trackCache = new Map<string, { track: Omit<AudioTrack, "requesterId" | "requesterTag">; expiresAt: number }>();
const TRACK_CACHE_TTL_MS = 10 * 60 * 1000;
const inFlightSearches = new Map<string, Promise<AudioTrack>>();
export const resolvedLavalinkTracks = new Map<string, any>();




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

  const inFlight = inFlightSearches.get(cacheKey);
  if (inFlight) {
    const pendingTrack = await inFlight;
    return {
      ...pendingTrack,
      requesterId: requester.id,
      requesterTag: requester.tag,
    };
  }

  if (trimmed.startsWith("saavn:") || /^https?:\/\/(?:www\.)?jiosaavn\.com\//i.test(trimmed)) {
    const saavnTrack = await resolveJioSaavnTrack(trimmed, requester);
    if (saavnTrack) return saavnTrack;
  }
  const isUrl = /^https?:\/\//i.test(trimmed);
  if (!isLavalinkAvailable()) {
    return resolveTrack(query, requester);
  }
  const node = getShoukakuNode();
  if (!node) {
    return resolveTrack(query, requester);
  }
  const hasPrefix = !isUrl && SEARCH_PREFIXES.some((prefix) => trimmed.toLowerCase().startsWith(prefix));
  const searches = isUrl || hasPrefix
    ? [trimmed]
    : SEARCH_PREFIXES.map((prefix) => `${prefix}${trimmed}`);

  let resolvedTrack: any = null;
  for (const s of searches) {
    try {
      const res = await node.rest.resolve(s);
      if (res && "data" in res) {
        if (Array.isArray(res.data) && res.data.length > 0) {
          resolvedTrack = res.data[0];
          break;
        } else if (res.data && typeof res.data === "object" && "info" in res.data) {
          resolvedTrack = res.data;
          break;
        }
      }
    } catch {
      // Continue to next search prefix
    }
  }

  if (!resolvedTrack) {
    return resolveTrack(query, requester);
  }

  const resolved: AudioTrack = {
    id: `track_${resolvedTrack.info.identifier || Date.now()}`,
    title: resolvedTrack.info.title,
    author: resolvedTrack.info.author || "Unknown Artist",
    durationMs: resolvedTrack.info.duration || 180_000,
    uri: resolvedTrack.info.uri || trimmed,
    artworkUrl: resolvedTrack.info.artworkUrl ?? DefaultAlbumArtwork,
    requesterId: requester.id,
    requesterTag: requester.tag,
  };
  if (resolvedLavalinkTracks.size > 1000) {
    const oldest = resolvedLavalinkTracks.keys().next().value;
    if (oldest) resolvedLavalinkTracks.delete(oldest);
  }
  resolvedLavalinkTracks.set(resolved.id, resolvedTrack);
  resolvedLavalinkTracks.set(resolved.uri, resolvedTrack);

  if (trackCache.size > 500) {
    const oldestKey = trackCache.keys().next().value;
    if (oldestKey) trackCache.delete(oldestKey);
  }
  trackCache.set(cacheKey, { track: resolved, expiresAt: now + TRACK_CACHE_TTL_MS });
  return resolved;
}

export async function resolveTracksOnline(
  query: string,
  requester: { id: string; tag: string },
): Promise<AudioTrack[]> {
  const trimmed = query.trim();
  if (trimmed.startsWith("saavn:") || /^https?:\/\/(?:www\.)?jiosaavn\.com\//i.test(trimmed)) {
    const saavnTrack = await resolveJioSaavnTrack(trimmed, requester);
    if (saavnTrack) return [saavnTrack];
  }
  const isUrl = /^https?:\/\//i.test(trimmed);
  if (!isLavalinkAvailable()) {
    return [resolveTrack(query, requester)];
  }
  const node = getShoukakuNode();
  if (!node) {
    return [resolveTrack(query, requester)];
  }
  const hasPrefix = !isUrl && SEARCH_PREFIXES.some((prefix) => trimmed.toLowerCase().startsWith(prefix));
  const searches = isUrl || hasPrefix
    ? [trimmed]
    : SEARCH_PREFIXES.map((prefix) => `${prefix}${trimmed}`);

  let resolvedTracks: any[] = [];
  for (const s of searches) {
    try {
      const res = await node.rest.resolve(s);
      if (res && "data" in res) {
        if (Array.isArray(res.data) && res.data.length > 0) {
          resolvedTracks = res.data;
          break;
        } else if (res.data && typeof res.data === "object" && "info" in res.data) {
          resolvedTracks = [res.data];
          break;
        }
      }
    } catch {
      // Continue to next search prefix
    }
  }

  if (!resolvedTracks.length) {
    return [resolveTrack(query, requester)];
  }

  return resolvedTracks.map((t) => ({
    id: `track_${t.info.identifier || Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: t.info.title,
    author: t.info.author || "Unknown Artist",
    durationMs: t.info.duration || 180_000,
    uri: t.info.uri || trimmed,
    artworkUrl: t.info.artworkUrl ?? DefaultAlbumArtwork,
    requesterId: requester.id,
    requesterTag: requester.tag,
  }));
}

export async function getAutoplayTrack(
  lastTrack?: AudioTrack | null,
): Promise<AudioTrack | null> {
  if (!isLavalinkAvailable()) return null;
  const node = getShoukakuNode();
  if (!node) return null;
  if (!lastTrack) return null;

  const cleanAuthor = lastTrack.author.replace(/ - Topic$/i, "").trim();
  const queries: string[] = [
    `ytmsearch:${cleanAuthor} ${lastTrack.title}`,
    `ytmsearch:${cleanAuthor} radio`,
    `ytmsearch:${cleanAuthor} top tracks`,
    `ytsearch:${cleanAuthor} songs`,
  ];

  for (const q of queries) {
    try {
      const res = await node.rest.resolve(q);
      const tracks = res && "data" in res && Array.isArray(res.data) ? res.data : [];
      const candidate = tracks.find((t: any) => {
        if (!t?.info?.title) return false;
        const dur = t.info.length;
        if (dur && (dur < 45_000 || dur > 720_000)) return false;

        const lower = t.info.title.toLowerCase();
        if (
          lower.includes("1 hour") ||
          lower.includes("10 hour") ||
          lower.includes("loop") ||
          lower.includes("podcast") ||
          lower.includes("reaction")
        ) {
          return false;
        }

        const candNorm = normalizeTitle(t.info.title);
        const lastNorm = normalizeTitle(lastTrack.title);
        if (candNorm === lastNorm) return false;
        if (calculateTitleSimilarity(candNorm, lastNorm) >= 0.70) return false;
        return true;
      });
      if (candidate) {
        const autoTrack: AudioTrack = {
          id: `track_${candidate.info.identifier || Date.now()}`,
          title: candidate.info.title,
          author: candidate.info.author || "Recommended Artist",
          durationMs: candidate.info.length || 180_000,
          uri: candidate.info.uri || `https://www.youtube.com/watch?v=${candidate.info.identifier}`,
          artworkUrl: candidate.info.artworkUrl ?? DefaultAlbumArtwork,
          requesterId: "autoplay",
          requesterTag: "AutoPlay 🤖",
        };
        resolvedLavalinkTracks.set(autoTrack.id, candidate);
        if (autoTrack.uri) {
          resolvedLavalinkTracks.set(autoTrack.uri, candidate);
        }
        return autoTrack;
      }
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
    if (trimmed.includes("spotify.com")) author = "Spotify";
    else if (trimmed.includes("soundcloud.com")) author = "SoundCloud";
    else if (trimmed.includes("bandcamp.com")) author = "Bandcamp";
    else if (trimmed.includes("deezer.com")) author = "Deezer";
    else if (trimmed.includes("youtube.com") || trimmed.includes("youtu.be")) author = "YouTube";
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

export function resolveTracks(
  query: string,
  requester: { id: string; tag: string },
): AudioTrack[] {
  return [resolveTrack(query, requester)];
}
