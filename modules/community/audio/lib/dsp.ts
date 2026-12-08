/**
 * Normalizes an audio track title by stripping bracketed metadata like:
 * "(Official Music Video)", "[Remix]", "(Live at Wembley)", "{Audio}",
 * lowering case, and removing non-alphanumeric characters.
 */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[([{].*?[)\]}]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

/**
 * Computes similarity between two normalized titles (0.0 to 1.0).
 * Exact and substring matches short-circuit; everything else is scored with
 * the Dice coefficient over character bigrams, which catches near-duplicates
 * such as "sailorsong" and "sailorsongremix".
 */
export function calculateTitleSimilarity(s1: string, s2: string): number {
  if (!s1 || !s2) return 0.0;
  if (s1 === s2) return 1.0;
  if (s1.length >= 4 && s2.length >= 4 && (s1.includes(s2) || s2.includes(s1))) {
    return 0.95;
  }

  const first = bigrams(s1);
  const second = bigrams(s2);
  if (first.size === 0 || second.size === 0) return 0.0;

  let shared = 0;
  for (const gram of first) {
    if (second.has(gram)) shared += 1;
  }
  return (2 * shared) / (first.size + second.size);
}

function bigrams(value: string): Set<string> {
  const grams = new Set<string>();
  for (let index = 0; index < value.length - 1; index += 1) {
    grams.add(value.slice(index, index + 2));
  }
  return grams;
}

/**
 * Computes human logarithmic loudness scaling from linear volume (0-100).
 */
export function scaleLogarithmicVolume(linearVolume: number): number {
  if (linearVolume <= 0) return 0;
  if (linearVolume >= 100) return 100;
  return Math.round(((10 ** (linearVolume / 100) - 1) / 9) * 100);
}
