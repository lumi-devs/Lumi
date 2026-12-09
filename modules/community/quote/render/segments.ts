import { parse as parseTwemoji } from "@twemoji/parser";
import type { Image } from "canvas";
import { QuoteEmoji } from "./theme.js";

export type QuoteSegment =
  | { kind: "text"; value: string }
  | { kind: "emoji"; url: string; fallback: string };

const DiscordEmoji = /<(a)?:(\w{1,32}):(\d{17,20})>/g;

export function segmentQuoteText(text: string): QuoteSegment[] {
  const segments: QuoteSegment[] = [];
  let cursor = 0;

  for (const entity of parseTwemoji(text, { assetType: "png" })) {
    const [start, end] = entity.indices;
    if (start > cursor) pushText(segments, text.slice(cursor, start));
    if (entity.url) {
      segments.push({ kind: "emoji", url: entity.url, fallback: entity.text });
    } else {
      pushText(segments, entity.text);
    }
    cursor = end;
  }

  if (cursor < text.length) pushText(segments, text.slice(cursor));
  return segments;
}

export function emojiUrls(segments: readonly QuoteSegment[]): string[] {
  const urls = new Set<string>();
  for (const segment of segments) {
    if (segment.kind === "emoji") urls.add(segment.url);
  }
  return [...urls];
}

export function useEmojiFallbacks(
  segments: readonly QuoteSegment[],
  images: ReadonlyMap<string, Image>,
): QuoteSegment[] {
  const resolved: QuoteSegment[] = [];

  for (const segment of segments) {
    if (segment.kind === "emoji" && !images.has(segment.url)) {
      pushLiteral(resolved, segment.fallback);
    } else {
      pushSegment(resolved, segment);
    }
  }

  return resolved;
}

function pushText(segments: QuoteSegment[], value: string): void {
  if (value.length === 0) return;

  let cursor = 0;
  for (const match of value.matchAll(DiscordEmoji)) {
    const index = match.index;
    if (index > cursor) pushLiteral(segments, value.slice(cursor, index));

    const animated = match[1] === "a";
    const id = match[3] as string;
    segments.push({
      kind: "emoji",
      url: `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "png"}?size=${QuoteEmoji.cdnSize}`,
      fallback: match[0],
    });
    cursor = index + match[0].length;
  }

  if (cursor < value.length) pushLiteral(segments, value.slice(cursor));
}

function pushLiteral(segments: QuoteSegment[], value: string): void {
  if (value.length > 0) pushSegment(segments, textSegment(value));
}

function pushSegment(segments: QuoteSegment[], segment: QuoteSegment): void {
  const previous = segments[segments.length - 1];
  if (segment.kind === "text" && previous?.kind === "text") {
    previous.value += segment.value;
    return;
  }
  segments.push(segment);
}

function textSegment(value: string): QuoteSegment {
  return { kind: "text", value };
}
