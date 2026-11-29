function decodeHtml(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

import type { AudioTrack } from "@lumi/audio";
import { DefaultAlbumArtwork } from "./constants.js";

interface JioSaavnSongPayload {
  readonly id?: string;
  readonly name?: string;
  readonly duration?: number | string;
  readonly artists?: {
    readonly primary?: readonly { readonly name?: string }[];
  };
  readonly image?: readonly { readonly url?: string }[];
  readonly downloadUrl?: readonly { readonly quality?: string; readonly url?: string }[];
}

interface JioSaavnApiResponse {
  readonly data?: JioSaavnSongPayload[] | { readonly results?: JioSaavnSongPayload[] };
}

export async function resolveJioSaavnTrack(
  query: string,
  requester: { id: string; tag: string },
): Promise<AudioTrack | null> {
  const isUrl = /^https?:\/\/(?:www\.)?jiosaavn\.com\//i.test(query.trim());
  const cleanQuery = query.replace(/^saavn:/i, "").trim();

  try {
    const searchParam = isUrl
      ? `link=${encodeURIComponent(query.trim())}`
      : `query=${encodeURIComponent(cleanQuery)}`;
    const endpoint = isUrl
      ? "https://saavn.sumit.co/api/songs"
      : "https://saavn.sumit.co/api/search/songs";

    const response = await fetch(`${endpoint}?${searchParam}`, {
      headers: { "User-Agent": "LumiMusicBot/2.0" }, signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;

    const payload = (await response.json()) as JioSaavnApiResponse;
    const rawData = payload.data;

    let song: JioSaavnSongPayload | undefined;
    if (Array.isArray(rawData)) {
      song = rawData[0];
    } else if (rawData && typeof rawData === "object" && "results" in rawData && Array.isArray(rawData.results)) {
      song = rawData.results[0];
    }

    if (!song || !song.name) return null;

    const stream =
      song.downloadUrl?.find((d) => d.quality === "320kbps")?.url ||
      song.downloadUrl?.slice(-1)[0]?.url;

    if (!stream) return null;

    const author =
      song.artists?.primary?.map((a) => a.name).filter(Boolean).join(", ") ||
      "JioSaavn Artist";

    const artwork = song.image?.slice(-1)[0]?.url ?? DefaultAlbumArtwork;
    const durationSec = typeof song.duration === "number" ? song.duration : Number(song.duration || 180);

    return {
      id: `saavn_${song.id || Date.now()}`,
      title: decodeHtml(song.name),
      author: decodeHtml(author),
      durationMs: durationSec * 1000,
      uri: stream,
      artworkUrl: artwork,
      requesterId: requester.id,
      requesterTag: requester.tag,
    };
  } catch (err) {
    console.warn("[audio:jiosaavn] Resolution error:", (err as Error).message);
    return null;
  }
}

export async function getJioSaavnRecommendations(query: string): Promise<string[]> {
  try {
    const clean = query.replace(/ - Topic$/i, "").trim();
    const response = await fetch(
      `https://saavn.sumit.co/api/search/songs?query=${encodeURIComponent(clean)}`,
      { headers: { "User-Agent": "LumiMusicBot/2.0" }, signal: AbortSignal.timeout(5_000) },
    );
    if (!response.ok) return [];

    const payload = (await response.json()) as JioSaavnApiResponse;
    const rawData = payload.data;

    const results =
      rawData && typeof rawData === "object" && "results" in rawData && Array.isArray(rawData.results)
        ? rawData.results
        : [];

    const queries: string[] = [];
    const seen = new Set<string>();

    for (const song of results) {
      if (!song.name) continue;
      const norm = song.name.toLowerCase().replace(/[^a-z0-9]/g, "").trim();
      if (seen.has(norm)) continue;
      seen.add(norm);

      const author = song.artists?.primary?.[0]?.name || "";
      queries.push(`${song.name} ${author}`.trim());
      if (queries.length >= 5) break;
    }

    return queries;
  } catch {
    return [];
  }
}
