import { mapWithConcurrency, safeFetchImage } from "@lumi/module-kit";
import {
  type Canvas,
  createCanvas,
  type Image,
  loadImage,
} from "canvas";
import { emojiUrls, type QuoteSegment } from "./segments.js";

export type Drawable = Image | Canvas;

const ImageTtlMs = 60 * 60_000;
const FailureTtlMs = 30_000;
const MaxImages = 256;
const EmojiConcurrency = 8;

const images = new Map<string, { image: Image; expires: number }>();
const failures = new Map<string, number>();
const inFlight = new Map<string, Promise<Image | null>>();

export async function loadAvatarImage(
  url: string,
  grayscale: boolean,
): Promise<Drawable | null> {
  if (url.length === 0) return null;
  const image = await loadImageUrl(url);
  if (!image) return null;
  return grayscale ? desaturate(image) : image;
}

export async function loadEmojiImages(
  segments: readonly QuoteSegment[],
): Promise<Map<string, Image>> {
  const imagesByUrl = new Map<string, Image>();

  await mapWithConcurrency(
    emojiUrls(segments),
    EmojiConcurrency,
    async (url) => {
      const image = await loadImageUrl(url);
      if (image) imagesByUrl.set(url, image);
    },
  );

  return imagesByUrl;
}

async function loadImageUrl(url: string): Promise<Image | null> {
  const now = Date.now();
  const cached = images.get(url);
  if (cached) {
    if (cached.expires > now) return cached.image;
    images.delete(url);
  }

  const failedAt = failures.get(url);
  if (failedAt !== undefined) {
    if (failedAt + FailureTtlMs > now) return null;
    failures.delete(url);
  }

  const existing = inFlight.get(url);
  if (existing) return existing;

  const task = safeFetchImage(url)
    .then(({ buffer }) => loadImage(buffer))
    .then((image) => {
      remember(url, image);
      return image;
    })
    .catch(() => {
      failures.set(url, Date.now());
      return null;
    })
    .finally(() => inFlight.delete(url));

  inFlight.set(url, task);
  return task;
}

function remember(url: string, image: Image): void {
  if (images.size >= MaxImages) {
    const oldest = images.keys().next().value;
    if (oldest !== undefined) images.delete(oldest);
  }
  images.set(url, { image, expires: Date.now() + ImageTtlMs });
}

function desaturate(image: Image): Canvas {
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);

  const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = frame;
  for (let index = 0; index < data.length; index += 4) {
    const luma =
      0.2126 * (data[index] as number) +
      0.7152 * (data[index + 1] as number) +
      0.0722 * (data[index + 2] as number);
    data[index] = luma;
    data[index + 1] = luma;
    data[index + 2] = luma;
  }
  ctx.putImageData(frame, 0, 0);
  return canvas;
}
