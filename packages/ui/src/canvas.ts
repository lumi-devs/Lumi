import { createCanvas, type Image, loadImage } from "canvas";
import { AttachmentBuilder } from "discord.js";

export interface CanvasContext2D {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  closePath(): void;
}

export function roundRect(
  ctx: CanvasContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

const DefaultMaxBytes = 1_000_000;
const DefaultQualities = [92, 80, 65] as const;
const DefaultDownscale = 0.75;
const NameBase = "image";
const ExtensionPattern = /\.(?:png|jpe?g|webp|avif)$/i;

export type RenderFormat = "png" | "jpeg";

export interface RenderableSource {
  toBuffer(): Buffer | Promise<Buffer>;
}

export interface RenderImageOptions {
  readonly name?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly qualities?: readonly number[] | undefined;
  readonly downscale?: number | undefined;
}

export interface RenderedImage {
  readonly buffer: Buffer;
  readonly name: string;
  readonly contentType: "image/png" | "image/jpeg";
  readonly reference: string;
}

export class ImageTooLargeError extends Error {
  readonly code: "IMAGE_TOO_LARGE" = "IMAGE_TOO_LARGE";

  constructor(
    readonly imageName: string,
    readonly bytes: number,
    readonly maxBytes: number,
  ) {
    super(
      `Rendered image "${imageName}" is ${bytes} bytes after re-encoding (limit ${maxBytes} bytes)`,
    );
    this.name = "ImageTooLargeError";
  }
}

const normalizeStem = (name: string | undefined): string => {
  const trimmed = (name ?? NameBase).trim();
  const withoutExtension = trimmed.replace(ExtensionPattern, "");
  return withoutExtension.length > 0 ? withoutExtension : NameBase;
};

const asPng = async (
  source: RenderableSource | Uint8Array,
): Promise<Buffer> => {
  if (Buffer.isBuffer(source)) return source;
  if (source instanceof Uint8Array) return Buffer.from(source);
  return await source.toBuffer();
};

const tryQualities = (
  image: Image,
  width: number,
  height: number,
  qualities: readonly number[],
  maxBytes: number,
  stem: string,
  smallest: number,
): { result?: RenderedImage; smallest: number } => {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, width, height);
  let best = smallest;
  for (const quality of qualities) {
    const ratio = Math.min(1, Math.max(0, quality / 100));
    const jpeg = canvas.toBuffer("image/jpeg", { quality: ratio });
    if (jpeg.length <= maxBytes) {
      return { result: complete(jpeg, stem, "jpeg"), smallest: best };
    }
    best = Math.min(best, jpeg.length);
  }
  return { smallest: best };
};

const complete = (
  buffer: Buffer,
  stem: string,
  format: RenderFormat,
): RenderedImage => {
  const name = `${stem}.${format === "png" ? "png" : "jpg"}`;
  return {
    buffer,
    name,
    contentType: format === "png" ? "image/png" : "image/jpeg",
    reference: `attachment://${name}`,
  };
};

export async function renderImage(
  source: RenderableSource | Uint8Array,
  options: RenderImageOptions = {},
): Promise<RenderedImage> {
  const stem = normalizeStem(options.name);
  const maxBytes = options.maxBytes ?? DefaultMaxBytes;
  const png = await asPng(source);

  if (png.length <= maxBytes) return complete(png, stem, "png");

  const image = await loadImage(png);
  const qualities = options.qualities ?? DefaultQualities;
  const factor = Math.min(1, Math.max(0.1, options.downscale ?? DefaultDownscale));

  const fullPass = tryQualities(
    image,
    image.width,
    image.height,
    qualities,
    maxBytes,
    stem,
    png.length,
  );
  if (fullPass.result) return fullPass.result;

  const width = Math.max(1, Math.floor(image.width * factor));
  const height = Math.max(1, Math.floor(image.height * factor));
  const scaledPass = tryQualities(
    image,
    width,
    height,
    qualities,
    maxBytes,
    stem,
    fullPass.smallest,
  );
  if (scaledPass.result) return scaledPass.result;

  throw new ImageTooLargeError(`${stem}.jpg`, scaledPass.smallest, maxBytes);
}

export function renderAttachment(image: RenderedImage): AttachmentBuilder {
  return new AttachmentBuilder(image.buffer, { name: image.name });
}
