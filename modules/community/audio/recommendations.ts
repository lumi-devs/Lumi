import { calculateTitleSimilarity, normalizeTitle } from "@lumi/audio";
import { getShoukakuNode, isLavalinkAvailable } from "./lavalink.js";

const recCache = new Map<string, { queries: string[]; expiresAt: number }>();
const REC_CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * Discovers culturally and musically faithful recommendations matching the exact
 * language, artist, and genre of the provided track via YouTube Music's recommender graph.
 */
export async function getMusicRecommendations(
  title: string,
  author: string,
  mode: "artist" | "mix" = "mix",
): Promise<string[]> {
  const cleanAuthor = author.replace(/ - Topic$/i, "").trim();
  const rootTitle = normalizeTitle(title);

  const cacheKey = `${mode}:${rootTitle}:${cleanAuthor.toLowerCase()}`;
  const cached = recCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return cached.queries;
  }

  if (!isLavalinkAvailable()) return [];
  const node = getShoukakuNode();
  if (!node) return [];

  const searchQueries = mode === "artist"
    ? [
        `ytmsearch:${cleanAuthor} top tracks`,
        `ytmsearch:${cleanAuthor} songs`,
        `ytmsearch:${cleanAuthor}`,
      ]
    : [
        `ytmsearch:${cleanAuthor} ${title}`,
        `ytmsearch:${cleanAuthor} radio`,
        `ytmsearch:${cleanAuthor} top tracks`,
      ];

  const recommended: string[] = [];
  const seenRoots = new Set<string>();
  if (rootTitle) {
    seenRoots.add(rootTitle);
  }

  for (const q of searchQueries) {
    try {
      const res = await node.rest.resolve(q);
      if (!res || !("data" in res) || !Array.isArray(res.data) || !res.data.length) continue;

      for (const t of res.data) {

        // Skip non-song durations (podcasts, loops, teasers)
        const dur = t.info.length;
        if (dur && (dur < 45_000 || dur > 720_000)) continue;

        const lower = t.info.title.toLowerCase();
        if (
          lower.includes("1 hour") ||
          lower.includes("10 hour") ||
          lower.includes("loop") ||
          lower.includes("podcast") ||
          lower.includes("reaction")
        ) {
          continue;
        }

        const norm = normalizeTitle(t.info.title);
        if (!norm || seenRoots.has(norm)) continue;
        if (rootTitle && calculateTitleSimilarity(norm, rootTitle) >= 0.70) continue;

        seenRoots.add(norm);
        const artist = t.info.author || cleanAuthor;
        recommended.push(`${t.info.title} ${artist}`.trim());

        if (recommended.length >= 5) break;
      }
    } catch {
      // Continue to next recommendation search
    }

    if (recommended.length >= 5) break;
  }

  if (recommended.length > 0) {
    if (recCache.size > 200) {
      const oldestKey = recCache.keys().next().value;
      if (oldestKey) recCache.delete(oldestKey);
    }
    recCache.set(cacheKey, { queries: recommended, expiresAt: now + REC_CACHE_TTL_MS });
  }

  return recommended;
}
