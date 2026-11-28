import type { AudioTrack } from "@lumi/audio";
import { DefaultAlbumArtwork } from "./constants.js";
import { getLavalinkManager, isLavalinkAvailable } from "./lavalink.js";

export async function resolveTrackOnline(
  query: string,
  requester: { id: string; tag: string },
): Promise<AudioTrack> {
  const trimmed = query.trim();
  const isUrl = /^https?:\/\//i.test(trimmed);

  const lavalink = getLavalinkManager();
  if (!lavalink || !isLavalinkAvailable()) {
    return resolveTrack(query, requester);
  }

  const node = [...lavalink.nodeManager.nodes.values()].find((n) => n.connected);
  if (!node) {
    return resolveTrack(query, requester);
  }

  const searchQuery = isUrl ? trimmed : `ytmsearch:${trimmed}`;
  const res = await node.search({ query: searchQuery }, { id: requester.id });

  if (!res || !res.tracks.length) {
    return resolveTrack(query, requester);
  }

  const t = res.tracks[0]!;
  return {
    id: `yt_${t.info.identifier || Date.now()}`,
    title: t.info.title,
    author: t.info.author || "YouTube",
    durationMs: t.info.duration || 180_000,
    uri: t.info.uri || trimmed,
    artworkUrl: t.info.artworkUrl ?? DefaultAlbumArtwork,
    requesterId: requester.id,
    requesterTag: requester.tag,
  };
}

export async function resolveTracksOnline(
  query: string,
  requester: { id: string; tag: string },
): Promise<AudioTrack[]> {
  const trimmed = query.trim();
  const isUrl = /^https?:\/\//i.test(trimmed);

  const lavalink = getLavalinkManager();
  if (!lavalink || !isLavalinkAvailable()) {
    return [resolveTrack(query, requester)];
  }

  const node = [...lavalink.nodeManager.nodes.values()].find((n) => n.connected);
  if (!node) {
    return [resolveTrack(query, requester)];
  }

  const searchQuery = isUrl ? trimmed : `ytmsearch:${trimmed}`;
  const res = await node.search({ query: searchQuery }, { id: requester.id });
  if (!res || !res.tracks.length) {
    return [resolveTrack(query, requester)];
  }

  return res.tracks.map((t) => ({
    id: `yt_${t.info.identifier || Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: t.info.title,
    author: t.info.author || "YouTube",
    durationMs: t.info.duration || 180_000,
    uri: t.info.uri || trimmed,
    artworkUrl: t.info.artworkUrl ?? DefaultAlbumArtwork,
    requesterId: requester.id,
    requesterTag: requester.tag,
  }));
}

export async function getAutoplayTrack(
  lastTrack: AudioTrack,
): Promise<AudioTrack | null> {
  const lavalink = getLavalinkManager();
  if (!lavalink || !isLavalinkAvailable()) return null;

  const node = [...lavalink.nodeManager.nodes.values()].find((n) => n.connected);
  if (!node) return null;

  try {
    const res = await node.search(
      { query: `ytmsearch:${lastTrack.author} recommendations` },
      { id: "autoplay" },
    );
    const alt = res?.tracks.find((t) => t.info.title !== lastTrack.title);
    if (!alt) return null;

    return {
      id: `yt_${alt.info.identifier || Date.now()}`,
      title: alt.info.title,
      author: alt.info.author || lastTrack.author,
      durationMs: alt.info.duration || 180_000,
      uri: alt.info.uri,
      artworkUrl: alt.info.artworkUrl ?? DefaultAlbumArtwork,
      requesterId: "autoplay",
      requesterTag: "AutoPlay 🤖",
    };
  } catch {
    return null;
  }
}

export function resolveTrack(
  query: string,
  requester: { id: string; tag: string },
): AudioTrack {
  const trimmed = query.trim();
  const isUrl = /^https?:\/\//i.test(trimmed);

  let title = trimmed;
  let author = "YouTube";

  if (isUrl) {
    if (trimmed.includes("spotify.com")) author = "Spotify";
    else if (trimmed.includes("soundcloud.com")) author = "SoundCloud";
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
