import { jaModel, Parser } from "budoux";
import type { CanvasRenderingContext2D, Image } from "canvas";
import type { QuoteSegment } from "./segments.js";
import { QuoteCard, QuoteEmoji, QuoteFontStack, QuoteText } from "./theme.js";

export type QuoteLine = QuoteSegment[];

export interface QuoteTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface QuoteTextLayout {
  lines: QuoteLine[];
  fontSize: number;
  top: number;
  bottom: number;
}

const BreakPriority = { none: 0, char: 1, phrase: 2 } as const;
type BreakPriority = (typeof BreakPriority)[keyof typeof BreakPriority];

interface Token {
  segment: QuoteSegment;
  width: number;
  priority: BreakPriority;
}

const NoLineStart = new Set(
  "、。，．,.）］｝〉》」』】〕〙〗)]}｡､･ーゝゞヽヾ々!?！？:;：；・…‥ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ".split(
    "",
  ),
);
const NoLineEnd = new Set("（［｛〈《「『【〔〘〖([{｢“‘".split(""));
const Cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]/u;

const segmenters = new Map<string, Intl.Segmenter>();
const breakpoints = new Map<string, BreakPriority[]>();
const BreakpointCacheLimit = 512;
let phraseParser: Parser | null = null;

export function quoteFont(size: number): string {
  return `${size}px ${QuoteFontStack}`;
}

export function fitQuoteText(
  ctx: CanvasRenderingContext2D,
  segments: readonly QuoteSegment[],
  box: QuoteTextBox,
): QuoteTextLayout {
  const max = Math.floor(QuoteText.sizeRatio * QuoteCard.height);
  const min = Math.floor(QuoteText.minSizeRatio * QuoteCard.height);
  let smallest: { lines: QuoteLine[]; fontSize: number } | null = null;

  for (let fontSize = max; fontSize >= min; fontSize -= 1) {
    ctx.font = quoteFont(fontSize);
    const measure = (text: string) => ctx.measureText(text).width;

    if (fontSize - 1 >= min && !mayFit(segments, measure, fontSize, box)) {
      continue;
    }

    const lines = wrapSegments(segments, measure, fontSize, box.width);
    if (lines.length <= lineBudget(fontSize, box)) {
      return layoutOf(lines, fontSize, box);
    }
    smallest = { lines, fontSize };
  }

  const fallback = smallest ?? {
    lines: wrapSegments(
      segments,
      (text) => {
        ctx.font = quoteFont(min);
        return ctx.measureText(text).width;
      },
      min,
      box.width,
    ),
    fontSize: min,
  };

  return layoutOf(
    truncateLines(ctx, fallback.lines, fallback.fontSize, box),
    fallback.fontSize,
    box,
  );
}

export function drawQuoteText(
  ctx: CanvasRenderingContext2D,
  layout: QuoteTextLayout,
  box: QuoteTextBox,
  images: ReadonlyMap<string, Image>,
): void {
  ctx.font = quoteFont(layout.fontSize);
  ctx.fillStyle = QuoteText.color;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  const sideMargin = layout.fontSize * QuoteEmoji.sideMarginRatio;
  const topMargin = layout.fontSize * QuoteEmoji.topMarginRatio;
  let baseline = layout.top + layout.fontSize;

  for (const line of layout.lines) {
    const widths = line.map((segment) =>
      segmentWidth(segment, (text) => ctx.measureText(text).width, layout.fontSize),
    );
    const width = widths.reduce((total, value) => total + value, 0);
    let x = box.x + (box.width - width) / 2;

    line.forEach((segment, index) => {
      if (segment.kind === "text") {
        ctx.fillText(segment.value, x, baseline);
      } else {
        const image = images.get(segment.url);
        if (image) {
          ctx.drawImage(
            image,
            x + sideMargin,
            baseline - layout.fontSize + topMargin,
            layout.fontSize,
            layout.fontSize,
          );
        }
      }
      x += widths[index] as number;
    });

    baseline += layout.fontSize * QuoteText.lineHeight;
  }
}

function layoutOf(
  lines: QuoteLine[],
  fontSize: number,
  box: QuoteTextBox,
): QuoteTextLayout {
  const blockHeight = lines.length * fontSize * QuoteText.lineHeight;
  const top = box.y + (box.height - blockHeight) / 2;
  return { lines, fontSize, top, bottom: top + blockHeight };
}

function lineBudget(fontSize: number, box: QuoteTextBox): number {
  const geometric = Math.max(
    1,
    Math.floor(box.height / (fontSize * QuoteText.lineHeight)),
  );
  return Math.min(QuoteText.maxLines, geometric);
}

function mayFit(
  segments: readonly QuoteSegment[],
  measure: (text: string) => number,
  fontSize: number,
  box: QuoteTextBox,
): boolean {
  const total = segments.reduce(
    (width, segment) => width + segmentWidth(segment, measure, fontSize),
    0,
  );
  return Math.ceil(total / box.width) <= lineBudget(fontSize, box);
}

function wrapSegments(
  segments: readonly QuoteSegment[],
  measure: (text: string) => number,
  fontSize: number,
  maxWidth: number,
): QuoteLine[] {
  const lines: QuoteLine[] = [];

  for (const paragraph of splitParagraphs(segments)) {
    lines.push(...wrapParagraph(paragraph, measure, fontSize, maxWidth));
  }

  return lines.length > 0 ? lines : [[]];
}

function splitParagraphs(segments: readonly QuoteSegment[]): QuoteSegment[][] {
  const paragraphs: QuoteSegment[][] = [[]];

  for (const segment of segments) {
    if (segment.kind !== "text") {
      paragraphs[paragraphs.length - 1]?.push(segment);
      continue;
    }

    const parts = segment.value.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) paragraphs.push([]);
      if (part.length > 0) paragraphs[paragraphs.length - 1]?.push(text(part));
    });
  }

  return paragraphs;
}

function wrapParagraph(
  segments: readonly QuoteSegment[],
  measure: (text: string) => number,
  fontSize: number,
  maxWidth: number,
): QuoteLine[] {
  const tokens = tokenize(segments, measure, fontSize);
  if (tokens.length === 0) return [[]];

  const lines: QuoteLine[] = [];
  let current: Token[] = [];
  let width = 0;

  const flush = () => {
    if (current.length > 0) lines.push(mergeTokens(current));
    current = [];
    width = 0;
  };

  for (const token of tokens) {
    if (current.length > 0 && width + token.width > maxWidth) {
      const at = lastBreakPoint(current, token);
      if (at === null) {
        flush();
      } else {
        const carried = current.splice(at);
        flush();
        current = carried;
        width = carried.reduce((total, item) => total + item.width, 0);
      }
    }

    if (current.length === 0 && token.width > maxWidth) {
      const pieces = splitOversized(token, measure, maxWidth);
      for (const piece of pieces.slice(0, -1)) lines.push([piece.segment]);
      const last = pieces[pieces.length - 1];
      if (last) {
        current = [last];
        width = last.width;
      }
      continue;
    }

    current.push(token);
    width += token.width;
  }

  flush();
  return lines.length > 0 ? lines : [[]];
}

function tokenize(
  segments: readonly QuoteSegment[],
  measure: (text: string) => number,
  fontSize: number,
): Token[] {
  const tokens: Token[] = [];

  for (const segment of segments) {
    if (segment.kind !== "text") {
      tokens.push({
        segment,
        width: emojiWidth(fontSize),
        priority: BreakPriority.phrase,
      });
      continue;
    }

    const priorities = findBreakpoints(segment.value);
    let start = 0;
    let priority: BreakPriority =
      tokens.length === 0 ? BreakPriority.none : BreakPriority.phrase;

    for (let index = 1; index <= segment.value.length; index += 1) {
      const here =
        index === segment.value.length
          ? BreakPriority.none
          : (priorities[index] ?? BreakPriority.none);
      if (here === BreakPriority.none && index < segment.value.length) continue;

      const value = segment.value.slice(start, index);
      tokens.push({
        segment: text(value),
        width: measure(value),
        priority,
      });
      start = index;
      priority = here;
    }
  }

  return tokens;
}

function lastBreakPoint(
  current: readonly Token[],
  incoming: Token,
): number | null {
  let best: number | null = null;
  let bestPriority: BreakPriority = BreakPriority.none;

  if (incoming.priority > BreakPriority.none) {
    best = current.length;
    bestPriority = incoming.priority;
  }

  for (let index = current.length - 1; index > 0; index -= 1) {
    const priority = current[index]?.priority ?? BreakPriority.none;
    if (priority > bestPriority) {
      best = index;
      bestPriority = priority;
      if (priority === BreakPriority.phrase) break;
    }
  }

  return best;
}

function splitOversized(
  token: Token,
  measure: (text: string) => number,
  maxWidth: number,
): Token[] {
  if (token.segment.kind !== "text") return [token];

  const value = token.segment.value;
  const boundaries = graphemeBoundaries(value);
  const pieces: Token[] = [];
  let start = 0;
  let width = 0;

  for (let index = 1; index < boundaries.length; index += 1) {
    const end = boundaries[index] as number;
    const candidate = value.slice(start, end);
    const candidateWidth = measure(candidate);

    if (candidateWidth > maxWidth && end - start > 1) {
      const cut = boundaries[index - 1] as number;
      const piece = value.slice(start, cut);
      pieces.push({
        segment: text(piece),
        width: measure(piece),
        priority: token.priority,
      });
      start = cut;
      index -= 1;
      continue;
    }

    width = candidateWidth;
  }

  if (start < value.length) {
    const piece = value.slice(start);
    pieces.push({
      segment: text(piece),
      width: width || measure(piece),
      priority:
        pieces.length === 0 ? token.priority : BreakPriority.char,
    });
  }

  return pieces.length > 0 ? pieces : [token];
}

function mergeTokens(tokens: readonly Token[]): QuoteLine {
  const line: QuoteLine = [];

  for (const token of tokens) {
    const previous = line[line.length - 1];
    if (token.segment.kind === "text" && previous?.kind === "text") {
      previous.value += token.segment.value;
    } else {
      line.push(token.segment);
    }
  }

  return line;
}

function truncateLines(
  ctx: CanvasRenderingContext2D,
  lines: readonly QuoteLine[],
  fontSize: number,
  box: QuoteTextBox,
): QuoteLine[] {
  const limit = lineBudget(fontSize, box);
  if (lines.length <= limit) return [...lines];

  const kept = lines.slice(0, limit).map((line) => [...line]);
  const last = kept[kept.length - 1];
  if (!last) return kept;

  ctx.font = quoteFont(fontSize);
  const measure = (value: string) => ctx.measureText(value).width;
  const ellipsisWidth = measure("…");
  const trimmed = [...last];
  const widths = trimmed.map((segment) =>
    segment.kind === "text" ? measure(segment.value) : emojiWidth(fontSize),
  );
  let width = widths.reduce((total, value) => total + value, 0);

  while (trimmed.length > 0) {
    const tail = trimmed[trimmed.length - 1];
    if (width + ellipsisWidth <= box.width) break;

    if (tail?.kind === "text") {
      const clusters = graphemes(tail.value);
      if (clusters.length > 1) {
        clusters.pop();
        const value = clusters.join("");
        width += measure(value) - (widths[widths.length - 1] ?? 0);
        widths[widths.length - 1] = measure(value);
        trimmed[trimmed.length - 1] = text(value);
        continue;
      }
    }

    width -= widths.pop() ?? 0;
    trimmed.pop();
  }

  const tail = trimmed[trimmed.length - 1];
  if (tail?.kind === "text") {
    trimmed[trimmed.length - 1] = text(`${tail.value}…`);
  } else {
    trimmed.push(text("…"));
  }

  kept[kept.length - 1] = trimmed;
  return kept;
}

function findBreakpoints(value: string): BreakPriority[] {
  const cached = breakpoints.get(value);
  if (cached) return cached;

  const priorities: BreakPriority[] = new Array(value.length + 1).fill(
    BreakPriority.none,
  );
  if (value.length === 0) return priorities;

  const legal = new Set(graphemeBoundaries(value));
  const mark = (index: number, priority: BreakPriority) => {
    if (index <= 0 || index >= value.length) return;
    if (!legal.has(index)) return;
    if ((priorities[index] ?? BreakPriority.none) >= priority) return;
    priorities[index] = priority;
  };

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] as string;
    if (char === " " || char === "\t") {
      let end = index + 1;
      while (end < value.length && (value[end] === " " || value[end] === "\t")) {
        end += 1;
      }
      mark(end, BreakPriority.phrase);
      index = end - 1;
    } else if (char === "-" || char === "/") {
      mark(index + 1, BreakPriority.phrase);
    }
  }

  for (const index of legal) {
    if (index <= 0 || index >= value.length) continue;
    const before = value[index - 1] as string;
    const after = value[index] as string;
    if (Cjk.test(before) || Cjk.test(after)) mark(index, BreakPriority.char);
  }

  for (const offset of phraseBreaks(value)) {
    mark(offset, BreakPriority.phrase);
  }

  applyKinsoku(value, priorities);
  rememberBreakpoints(value, priorities);
  return priorities;
}

function phraseBreaks(value: string): number[] {
  phraseParser ??= new Parser(jaModel);
  const offsets: number[] = [];
  let offset = 0;
  for (const chunk of phraseParser.parse(value)) {
    offset += chunk.length;
    offsets.push(offset);
  }
  return offsets;
}

function applyKinsoku(value: string, priorities: BreakPriority[]): void {
  for (let index = 1; index < value.length; index += 1) {
    if (priorities[index] === BreakPriority.none) continue;
    if (NoLineStart.has(value[index] as string)) {
      priorities[index] = BreakPriority.none;
    } else if (NoLineEnd.has(value[index - 1] as string)) {
      priorities[index] = BreakPriority.none;
    }
  }
}

function rememberBreakpoints(
  value: string,
  priorities: BreakPriority[],
): void {
  if (breakpoints.size >= BreakpointCacheLimit) {
    const oldest = breakpoints.keys().next().value;
    if (oldest !== undefined) breakpoints.delete(oldest);
  }
  breakpoints.set(value, priorities);
}

function segmentWidth(
  segment: QuoteSegment,
  measure: (text: string) => number,
  fontSize: number,
): number {
  return segment.kind === "text" ? measure(segment.value) : emojiWidth(fontSize);
}

function emojiWidth(fontSize: number): number {
  return fontSize * (1 + QuoteEmoji.sideMarginRatio * 2);
}

function text(value: string): QuoteSegment {
  return { kind: "text", value };
}

function segmenter(): Intl.Segmenter {
  let segmenter = segmenters.get("ja");
  if (!segmenter) {
    segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });
    segmenters.set("ja", segmenter);
  }
  return segmenter;
}

function graphemes(value: string): string[] {
  const out: string[] = [];
  for (const { segment } of segmenter().segment(value)) out.push(segment);
  return out;
}

function graphemeBoundaries(value: string): number[] {
  const out: number[] = [];
  for (const { index } of segmenter().segment(value)) out.push(index);
  out.push(value.length);
  return out;
}
