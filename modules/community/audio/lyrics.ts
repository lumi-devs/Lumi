/**
 * Clean Lyrics Resolver using LRCLIB API and Lavalink client integration.
 */

export interface LyricsResult {
  title: string;
  artist: string;
  lyrics: string;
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
        headers: { "User-Agent": "Lumi-Music-Bot/2.0" }, signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          plainLyrics?: string;
          trackName?: string;
          artistName?: string;
        };
        if (data.plainLyrics?.trim()) {
          const result: LyricsResult = {
            title: data.trackName ?? cleanedTitle,
            artist: data.artistName ?? cleanedArtist,
            lyrics: data.plainLyrics.trim(),
          };
          lyricsCache.set(cleanedTitle, cleanedArtist, result);
          return result;
        }
      }
    }

    // 2. Search fallback
    const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanedTitle} ${cleanedArtist}`.trim())}`;
    const searchRes = await fetch(searchUrl, {
      headers: { "User-Agent": "Lumi-Music-Bot/2.0" }, signal: AbortSignal.timeout(5_000),
    });
    if (searchRes.ok) {
      const items = (await searchRes.json()) as Array<{
        plainLyrics?: string;
        trackName?: string;
        artistName?: string;
      }>;
      for (const item of items) {
        if (item.plainLyrics?.trim()) {
          const result: LyricsResult = {
            title: item.trackName ?? cleanedTitle,
            artist: item.artistName ?? cleanedArtist,
            lyrics: item.plainLyrics.trim(),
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

/** Export for testing purposes */
export function clearLyricsCache(): void {
  lyricsCache.clear();
}

