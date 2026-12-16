/**
 * Clean Lyrics Resolver using LRCLIB API and Lavalink client integration.
 */

export interface SyncedLyricLine {
  readonly timeMs: number;
  readonly text: string;
}

export interface LyricsResult {
  title: string;
  artist: string;
  lyrics: string;
  syncedLyrics?: SyncedLyricLine[];
}

const LrcLineRegex = /^\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/;

export function parseSyncedLyrics(raw: string): SyncedLyricLine[] {
  const lines: SyncedLyricLine[] = [];
  for (const row of raw.split(/\r?\n/)) {
    const match = LrcLineRegex.exec(row.trim());
    if (!match) continue;
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const fracRaw = match[3] ?? "0";
    const ms = Number(fracRaw.padEnd(3, "0").slice(0, 3));
    const text = (match[4] ?? "").trim();
    if (!text) continue;
    lines.push({
      timeMs: minutes * 60_000 + seconds * 1000 + ms,
      text,
    });
  }
  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

export function renderSyncedLyricsWindow(
  lines: readonly SyncedLyricLine[],
  positionMs: number,
  windowSize = 9,
): string {
  if (lines.length === 0) return "";
  let activeIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.timeMs <= positionMs) {
      activeIdx = i;
    } else {
      break;
    }
  }
  const half = Math.floor(windowSize / 2);
  const start = Math.max(
    0,
    Math.min(activeIdx - half, Math.max(0, lines.length - windowSize)),
  );
  const end = Math.min(lines.length, start + windowSize);
  return lines
    .slice(start, end)
    .map((line, offset) =>
      start + offset === activeIdx ? `▶ **${line.text}**` : line.text,
    )
    .join("\n");
}

/** Cache entry with timestamp for TTL validation */
interface CacheEntry {
  value: LyricsResult;
  expiresAt: number;
}

/** Bounded LRU cache for lyrics: max 100 entries, 1-hour TTL */
class LyricsCache {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly maxSize = 100;
  private readonly ttlMs = 60 * 60 * 1000; // 1 hour

  private makeKey(title: string, artist?: string): string {
    return `${title.toLowerCase()}|${(artist ?? "").toLowerCase()}`;
  }

  private evictIfNeeded(): void {
    if (this.cache.size >= this.maxSize) {
      // Remove oldest entry (first inserted)
      const firstKey = this.cache.keys().next().value;
      if (firstKey !== undefined) {
        this.cache.delete(firstKey);
      }
    }
  }

  private isExpired(entry: CacheEntry): boolean {
    return Date.now() > entry.expiresAt;
  }

  get(title: string, artist?: string): LyricsResult | null {
    const key = this.makeKey(title, artist);
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (this.isExpired(entry)) {
      this.cache.delete(key);
      return null;
    }
    // Move to end (mark as recently used)
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }

  set(title: string, artist: string | undefined, value: LyricsResult): void {
    const key = this.makeKey(title, artist);
    this.evictIfNeeded();
    this.cache.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  /** Clear all entries (useful for testing) */
  clear(): void {
    this.cache.clear();
  }
}

const lyricsCache = new LyricsCache();

function cleanQuery(query: string): string {
  return query
    .replace(/\s*\(.*?\)/g, "")
    .replace(/\s*\[.*?\]/g, "")
    .replace(/ft\..*$/i, "")
    .replace(/feat\..*$/i, "")
    .replace(/official\s*(music\s*)?video/i, "")
    .replace(/audio\s*song/i, "")
    .replace(/full\s*song/i, "")
    .replace(/lyric(s)?(\s*video)?/i, "")
    .trim();
}

export async function fetchLyrics(
  title: string,
  artist?: string,
): Promise<LyricsResult | null> {
  const cleanedTitle = cleanQuery(title);
  const cleanedArtist = artist ? cleanQuery(artist) : "";

  // Check cache first
  const cached = lyricsCache.get(cleanedTitle, cleanedArtist);
  if (cached) return cached;

  try {
    // 1. Direct match by track & artist
    if (cleanedArtist) {
      const url = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanedTitle)}&artist_name=${encodeURIComponent(cleanedArtist)}`;
      const res = await fetch(url, {
        headers: { "User-Agent": "Lumi-Music-Bot/2.0" },
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          plainLyrics?: string;
          syncedLyrics?: string;
          trackName?: string;
          artistName?: string;
        };
        const parsedSynced = data.syncedLyrics
          ? parseSyncedLyrics(data.syncedLyrics)
          : undefined;
        const plain =
          data.plainLyrics?.trim() ||
          parsedSynced?.map((l) => l.text).join("\n") ||
          "";
        if (plain) {
          const result: LyricsResult = {
            title: data.trackName ?? cleanedTitle,
            artist: data.artistName ?? cleanedArtist,
            lyrics: plain,
            ...(parsedSynced?.length ? { syncedLyrics: parsedSynced } : {}),
          };
          lyricsCache.set(cleanedTitle, cleanedArtist, result);
          return result;
        }
      }
    }

    // 2. Search fallback
    const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanedTitle} ${cleanedArtist}`.trim())}`;
    const searchRes = await fetch(searchUrl, {
      headers: { "User-Agent": "Lumi-Music-Bot/2.0" },
      signal: AbortSignal.timeout(5_000),
    });
    if (searchRes.ok) {
      const items = (await searchRes.json()) as Array<{
        plainLyrics?: string;
        syncedLyrics?: string;
        trackName?: string;
        artistName?: string;
      }>;
      for (const item of items) {
        const parsedSynced = item.syncedLyrics
          ? parseSyncedLyrics(item.syncedLyrics)
          : undefined;
        const plain =
          item.plainLyrics?.trim() ||
          parsedSynced?.map((l) => l.text).join("\n") ||
          "";
        if (plain) {
          const result: LyricsResult = {
            title: item.trackName ?? cleanedTitle,
            artist: item.artistName ?? cleanedArtist,
            lyrics: plain,
            ...(parsedSynced?.length ? { syncedLyrics: parsedSynced } : {}),
          };
          lyricsCache.set(cleanedTitle, cleanedArtist, result);
          return result;
        }
      }
    }
  } catch (error) {
    console.error("[audio:lyrics] Failed to fetch lyrics:", error);
  }

  return null;
}
