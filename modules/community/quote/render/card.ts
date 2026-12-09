import { type CanvasRenderingContext2D, createCanvas } from "canvas";
import {
  type Drawable,
  loadAvatarImage,
  loadEmojiImages,
} from "./assets.js";
import { ensureQuoteFonts } from "./fonts.js";
import { segmentQuoteText, useEmojiFallbacks } from "./segments.js";
import { drawQuoteText, fitQuoteText, quoteFont } from "./text.js";
import {
  QuoteAvatar,
  QuoteCard,
  QuoteHandle,
  QuoteName,
  QuoteTextArea,
  QuoteWatermark,
} from "./theme.js";

export interface QuoteCardData {
  text: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  watermark: string;
  grayscale: boolean;
}

export async function renderQuoteCard(data: QuoteCardData): Promise<Buffer> {
  const segments = segmentQuoteText(data.text);
  const fonts = ensureQuoteFonts(data.text);
  const [emojiImages, avatar] = await Promise.all([
    loadEmojiImages(segments),
    loadAvatarImage(data.avatarUrl, data.grayscale),
  ]);
  await fonts;

  const resolved = useEmojiFallbacks(segments, emojiImages);
  const canvas = createCanvas(QuoteCard.width, QuoteCard.height);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = QuoteCard.background;
  ctx.fillRect(0, 0, QuoteCard.width, QuoteCard.height);

  drawAvatar(ctx, avatar, data.displayName || data.username);

  const textBox = {
    x:
      QuoteCard.width *
      (QuoteAvatar.widthRatio + QuoteTextArea.sideGapRatio),
    y: QuoteCard.height * QuoteTextArea.topRatio,
    width:
      QuoteCard.width *
      (1 - QuoteAvatar.widthRatio - QuoteTextArea.sideGapRatio * 2),
    height: QuoteCard.height * QuoteTextArea.heightRatio,
  };

  const layout = fitQuoteText(ctx, resolved, textBox);
  drawQuoteText(ctx, layout, textBox, emojiImages);
  drawAttribution(ctx, data, layout.bottom, textBox);
  drawWatermark(ctx, data.watermark);

  return canvas.toBuffer("image/png");
}

function drawAvatar(
  ctx: CanvasRenderingContext2D,
  avatar: Drawable | null,
  displayName: string,
): void {
  const width = Math.ceil(QuoteCard.width * QuoteAvatar.widthRatio);
  const height = QuoteCard.height;
  const layer = createCanvas(width, height);
  const layerCtx = layer.getContext("2d");

  if (avatar) {
    const scale = Math.max(width / avatar.width, height / avatar.height);
    const sourceWidth = width / scale;
    const sourceHeight = height / scale;
    layerCtx.drawImage(
      avatar,
      (avatar.width - sourceWidth) / 2,
      (avatar.height - sourceHeight) / 2,
      sourceWidth,
      sourceHeight,
      0,
      0,
      width,
      height,
    );
  } else {
    layerCtx.fillStyle = QuoteAvatar.fallbackBackground;
    layerCtx.fillRect(0, 0, width, height);

    const initial = displayName.trim().charAt(0);
    if (initial) {
      layerCtx.fillStyle = QuoteAvatar.fallbackColor;
      layerCtx.font = quoteFont(
        Math.min(width, height) * QuoteAvatar.initialSizeRatio,
      );
      layerCtx.textAlign = "center";
      layerCtx.textBaseline = "middle";
      layerCtx.fillText(initial.toUpperCase(), width / 2, height / 2);
    }
  }

  const fade = layerCtx.createLinearGradient(
    QuoteCard.width * QuoteAvatar.gradientStartRatio,
    0,
    QuoteCard.width * QuoteAvatar.gradientEndRatio,
    0,
  );
  for (const [offset, alpha] of QuoteAvatar.gradientStops) {
    fade.addColorStop(offset, `rgba(0, 0, 0, ${alpha})`);
  }

  layerCtx.globalCompositeOperation = "destination-out";
  layerCtx.fillStyle = fade;
  layerCtx.fillRect(0, 0, width, height);
  layerCtx.globalCompositeOperation = "source-over";

  ctx.drawImage(layer, 0, 0);
}

function drawAttribution(
  ctx: CanvasRenderingContext2D,
  data: QuoteCardData,
  quoteBottom: number,
  box: { x: number; width: number },
): void {
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";

  const centreX = box.x + box.width / 2;
  let y = quoteBottom + QuoteCard.height * QuoteName.gapRatio;

  const displayName = data.displayName || data.username;
  if (displayName) {
    const size = QuoteCard.height * QuoteName.sizeRatio;
    ctx.font = quoteFont(size);
    ctx.fillStyle = QuoteName.color;
    const baseline = y + size;
    ctx.fillText(`${QuoteName.prefix}${displayName}`, centreX, baseline);
    y = baseline + QuoteCard.height * QuoteHandle.gapRatio;
  }

  if (data.username) {
    const size = QuoteCard.height * QuoteHandle.sizeRatio;
    ctx.font = quoteFont(size);
    ctx.fillStyle = QuoteHandle.color;
    ctx.fillText(`${QuoteHandle.prefix}${data.username}`, centreX, y + size);
  }
}

function drawWatermark(
  ctx: CanvasRenderingContext2D,
  watermark: string,
): void {
  const text = watermark.trim();
  if (text.length === 0) return;

  const size = QuoteCard.height * QuoteWatermark.sizeRatio;
  ctx.font = quoteFont(size);
  ctx.fillStyle = QuoteWatermark.color;
  ctx.textAlign = "right";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(
    text,
    QuoteCard.width - QuoteCard.width * QuoteWatermark.marginRatio,
    QuoteCard.height - QuoteCard.height * QuoteWatermark.marginRatio,
  );
}
