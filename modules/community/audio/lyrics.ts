/**
 * Clean Lyrics Resolver using LRCLIB API and Lavalink client integration.
 */

export interface LyricsResult {
  title: string;
  artist: string;
  lyrics: string;
}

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

  try {
    // 1. Direct match by track & artist
    if (cleanedArtist) {
      const url = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanedTitle)}&artist_name=${encodeURIComponent(cleanedArtist)}`;
      const res = await fetch(url, {
        headers: { "User-Agent": "Lumi-Music-Bot/2.0" },
      });
      if (res.ok) {
        const data = (await res.json()) as {
          plainLyrics?: string;
          trackName?: string;
          artistName?: string;
        };
        if (data.plainLyrics?.trim()) {
          return {
            title: data.trackName ?? cleanedTitle,
            artist: data.artistName ?? cleanedArtist,
            lyrics: data.plainLyrics.trim(),
          };
        }
      }
    }

    // 2. Search fallback
    const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanedTitle} ${cleanedArtist}`.trim())}`;
    const searchRes = await fetch(searchUrl, {
      headers: { "User-Agent": "Lumi-Music-Bot/2.0" },
    });
    if (searchRes.ok) {
      const items = (await searchRes.json()) as Array<{
        plainLyrics?: string;
        trackName?: string;
        artistName?: string;
      }>;
      for (const item of items) {
        if (item.plainLyrics?.trim()) {
          return {
            title: item.trackName ?? cleanedTitle,
            artist: item.artistName ?? cleanedArtist,
            lyrics: item.plainLyrics.trim(),
          };
        }
      }
    }
  } catch (error) {
    console.error("[audio:lyrics] Failed to fetch lyrics:", error);
  }

  return null;
}
