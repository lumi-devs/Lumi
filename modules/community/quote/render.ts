import { safeFetchImage } from "@lumi/module-kit";
import {
  type Canvas,
  type CanvasRenderingContext2D,
  createCanvas,
  type Image,
  loadImage,
} from "canvas";
import type { Message } from "discord.js";
import type { QuoteAvatarSource, QuoteNameSource } from "./constants.js";
import { extractQuoteText, resolveTextMentions } from "./reference.js";

export interface QuoteRenderOptions {
  color: boolean;
  watermark: string;
  nameSource: QuoteNameSource;
  avatarSource: QuoteAvatarSource;
  stripMarkdown: boolean;
  resolveMentions: boolean;
}

export type QuoteInput =
  | {
      kind: "message";
      message: Message;
      options: QuoteRenderOptions;
    }
  | {
      kind: "text";
      text: string;
      username: string;
      displayName: string;
      avatarUrl: string;
      options: QuoteRenderOptions;
    };

export interface QuoteRenderer {
  render(input: QuoteInput): Promise<Buffer>;
}

interface QuoteView {
  text: string;
  username: string;
  displayName: string;
  avatarUrl: string;
}

const CardWidth = 1200;
const CardHeight = 630;
const AvatarCenterX = 300;
const AvatarCenterY = 315;
const AvatarSize = 150;
const TextCenterX = 890;
const TextWidth = 500;
const NameBaseline = 470;
const HandleBaseline = 500;
const WatermarkBaseline = 596;
const NameFont = "24px sans-serif";
const HandleFont = "18px sans-serif";
const BodyCenterY = 280;
const WatermarkFont = "24px sans-serif";
const BackgroundTop = "#2b2b2f";
const BackgroundBottom = "#101012";
const Foreground = "#f2f2f3";
const Muted = "#85858a";
const WatermarkColor = "#7a7a7f";
const FallbackInitial = "#8a8a8b";

const MarkdownRules: ReadonlyArray<readonly [RegExp, string]> = [
  [/```[a-z0-9]*\n?([\s\S]*?)```/gi, "$1"],
  [/`([^`]+)`/g, "$1"],
  [/\*\*\*([^*]+)\*\*\*/g, "$1"],
  [/\*\*([^*]+)\*\*/g, "$1"],
  [/\*([^*]+)\*/g, "$1"],
  [/___([^_]+)___/g, "$1"],
  [/__([^_]+)__/g, "$1"],
  [/_([^_]+)_/g, "$1"],
  [/~~([^~]+)~~/g, "$1"],
  [/\|\|([^|]+)\|\|/g, "$1"],
  [/^>\s?/gm, ""],
  [/^#{1,6}\s+/gm, ""],
];

export const stripMarkdown = (text: string): string =>
  MarkdownRules.reduce(
    (value, [pattern, replacement]) => value.replace(pattern, replacement),
    text,
  );

export const resolveCustomEmoji = (text: string): string =>
  text.replace(/<a?:([a-zA-Z0-9_]+):\d+>/g, ":$1:");

function viewOf(input: QuoteInput): QuoteView {
  if (input.kind === "text") {
    return {
      text: input.text,
      username: input.username,
      displayName: input.displayName,
      avatarUrl: input.avatarUrl,
    };
  }

  const { message, options } = input;
  const author = message.author;
  const member = message.member;
  const raw = extractQuoteText(message);
  const displayName =
    options.nameSource === "nickname"
      ? (member?.displayName ?? author.globalName ?? author.username)
      : (author.globalName ?? author.username);
  const avatarUrl =
    options.avatarSource === "guild" && member
      ? member.displayAvatarURL({ size: 256, extension: "png" })
      : author.displayAvatarURL({ size: 256, extension: "png" });
  return {
    text: options.resolveMentions
      ? resolveTextMentions(raw, message.guild ?? null)
      : raw,
    username: author.username,
    displayName,
    avatarUrl,
  };
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const lines: string[] = [];

  for (const paragraph of text.split("\n")) {
    if (paragraph.trim().length === 0) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const candidate = line.length === 0 ? word : `${line} ${word}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line.length > 0) lines.push(line);
      if (ctx.measureText(word).width <= maxWidth) {
        line = word;
        continue;
      }
      let chunk = "";
      for (const char of word) {
        if (chunk.length > 0 && ctx.measureText(chunk + char).width > maxWidth) {
          lines.push(chunk);
          chunk = char;
        } else {
          chunk += char;
        }
      }
      line = chunk;
    }
    if (line.length > 0) lines.push(line);
  }

  return lines.length > 0 ? lines : [""];
}

function ellipsize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let value = text;
  while (value.length > 1 && ctx.measureText(`${value}…`).width > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value}…`;
}

function desaturate(image: Image): Canvas {
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = frame;
  for (let index = 0; index < data.length; index += 4) {
    const gray =
      0.299 * (data[index] ?? 0) +
      0.587 * (data[index + 1] ?? 0) +
      0.114 * (data[index + 2] ?? 0);
    data[index] = gray;
    data[index + 1] = gray;
    data[index + 2] = gray;
  }
  ctx.putImageData(frame, 0, 0);
  return canvas;
}

async function loadAvatar(
  url: string,
  color: boolean,
): Promise<Canvas | Image | null> {
  try {
    const { buffer } = await safeFetchImage(url);
    const image = await loadImage(buffer);
    return color ? image : desaturate(image);
  } catch {
    return null;
  }
}

const BodyMinSize = 24;
const BodyMaxSize = 40;
const BodyLineRatio = 1.4;
const TextMaxHeight = NameBaseline - 120;

interface BodyLayout {
  lines: string[];
  size: number;
  lineHeight: number;
}

function layoutBody(
  ctx: CanvasRenderingContext2D,
  body: string,
): BodyLayout {
  for (let size = BodyMaxSize; size >= BodyMinSize; size -= 4) {
    ctx.font = `${size}px sans-serif`;
    const lineHeight = Math.round(size * BodyLineRatio);
    const lines = wrapText(ctx, body, TextWidth);
    if (lines.length * lineHeight <= TextMaxHeight) {
      return { lines, size, lineHeight };
    }
    if (size === BodyMinSize) {
      const visible = Math.max(
        1,
        Math.floor(TextMaxHeight / lineHeight),
      );
      const kept = lines.slice(0, visible);
      kept[kept.length - 1] = `${kept[kept.length - 1]}…`;
      return { lines: kept, size, lineHeight };
    }
  }
  return { lines: [body], size: BodyMinSize, lineHeight: BodyMinSize };
}

export const defaultQuoteRenderer: QuoteRenderer = {
  async render(input) {
    const view = viewOf(input);
    const text = input.options.stripMarkdown
      ? stripMarkdown(view.text)
      : view.text;
    const body = resolveCustomEmoji(text).trim();
    const watermark = input.options.watermark.trim();

    const canvas = createCanvas(CardWidth, CardHeight);
    const ctx = canvas.getContext("2d");

    const background = ctx.createLinearGradient(0, 0, 0, CardHeight);
    background.addColorStop(0, BackgroundTop);
    background.addColorStop(1, BackgroundBottom);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, CardWidth, CardHeight);

    const avatar = await loadAvatar(view.avatarUrl, input.options.color);
    if (avatar) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(
        AvatarCenterX,
        AvatarCenterY,
        AvatarSize / 2,
        0,
        Math.PI * 2,
      );
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(
        avatar,
        AvatarCenterX - AvatarSize / 2,
        AvatarCenterY - AvatarSize / 2,
        AvatarSize,
        AvatarSize,
      );
      ctx.restore();
    } else {
      const initial = view.displayName.trim().charAt(0).toUpperCase();
      if (initial) {
        ctx.fillStyle = FallbackInitial;
        ctx.font = "bold 96px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(initial, AvatarCenterX, AvatarCenterY);
      }
    }

    ctx.fillStyle = Foreground;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const layout = layoutBody(ctx, body);
    ctx.font = `${layout.size}px sans-serif`;
    const textTop =
      BodyCenterY - (layout.lines.length * layout.lineHeight) / 2;
    for (const [index, line] of layout.lines.entries()) {
      ctx.fillText(line, TextCenterX, textTop + index * layout.lineHeight);
    }

    ctx.font = NameFont;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(`- ${ellipsize(ctx, view.displayName, TextWidth)}`, TextCenterX, NameBaseline);

    ctx.font = HandleFont;
    ctx.fillStyle = Muted;
    ctx.fillText(`@${view.username}`, TextCenterX, HandleBaseline);

    if (watermark) {
      ctx.fillStyle = WatermarkColor;
      ctx.font = WatermarkFont;
      ctx.textAlign = "right";
      ctx.fillText(watermark, CardWidth - 70, WatermarkBaseline);
    }

    return canvas.toBuffer("image/png");
  },
};
