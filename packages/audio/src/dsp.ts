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
 * Computes similarity ratio between two normalized titles (0.0 to 1.0).
 */
export function calculateTitleSimilarity(s1: string, s2: string): number {
  if (s1 === s2) return 1.0;
  if (
    s1.length >= 4 &&
    s2.length >= 4 &&
    (s1.includes(s2) || s2.includes(s1))
  ) {
    return 0.95;
  }
  return 0.0;
}

/**
 * Computes human logarithmic loudness scaling from linear volume (0-100).
 */
export function scaleLogarithmicVolume(linearVolume: number): number {
  if (linearVolume <= 0) return 0;
  if (linearVolume >= 100) return 100;
  return Math.round(((10 ** (linearVolume / 100) - 1) / 9) * 100);
}
