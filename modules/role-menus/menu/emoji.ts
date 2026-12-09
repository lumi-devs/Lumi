const CustomEmojiPattern = /^<(a?):([A-Za-z0-9_]+):(\d{17,20})>$/;
const MaxEmojiLength = 64;

export interface ReactionEmojiLike {
  readonly id: string | null;
  readonly name: string | null;
}

/**
 * Normalizes an emoji string from configuration or a message to a stable key.
 * Custom emoji are keyed by ID so renamed emoji and animated variants match;
 * unicode emoji are keyed by their rendered value.
 */
export function parseEmojiString(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MaxEmojiLength) return null;
  const custom = CustomEmojiPattern.exec(trimmed);
  if (custom) return `id:${custom[3]}`;
  if (/\s/.test(trimmed)) return null;
  return `unicode:${trimmed}`;
}

export function emojiKeyFromReaction(emoji: ReactionEmojiLike): string | null {
  if (emoji.id) return `id:${emoji.id}`;
  const name = emoji.name?.trim();
  if (!name) return null;
  return `unicode:${name}`;
}

export function isCustomEmojiKey(key: string): boolean {
  return key.startsWith("id:");
}
