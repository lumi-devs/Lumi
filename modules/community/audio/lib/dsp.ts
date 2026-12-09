export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[([{].*?[)\]}]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

export function calculateTitleSimilarity(s1: string, s2: string): number {
  if (!s1 || !s2) return 0.0;
  if (s1 === s2) return 1.0;
  if (
    s1.length >= 4 &&
    s2.length >= 4 &&
    (s1.includes(s2) || s2.includes(s1))
  ) {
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
