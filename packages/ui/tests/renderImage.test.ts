import { createCanvas, loadImage } from "canvas";
import { describe, expect, it } from "vitest";
import {
  ImageTooLargeError,
  renderAttachment,
  renderImage,
} from "../src/index.ts";

const createNoiseCanvas = (width: number, height: number) => {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, height);
  let state = 0x2f6e2b1;
  for (let index = 0; index < image.data.length; index += 4) {
    state = (state * 1664525 + 1013904223) >>> 0;
    image.data[index] = state & 0xff;
    image.data[index + 1] = (state >>> 8) & 0xff;
    image.data[index + 2] = (state >>> 16) & 0xff;
    image.data[index + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
};

describe("renderImage", () => {
  it("passes an under-cap PNG through unchanged", async () => {
    const canvas = createNoiseCanvas(48, 48);
    const png = canvas.toBuffer("image/png");

    const result = await renderImage(canvas, {
      name: "rank.png",
      maxBytes: png.length,
    });

    expect(result.buffer.equals(png)).toBe(true);
    expect(result.name).toBe("rank.png");
    expect(result.contentType).toBe("image/png");
    expect(result.reference).toBe("attachment://rank.png");
  });

  it("re-encodes an oversized PNG as JPEG under the cap", async () => {
    const canvas = createNoiseCanvas(128, 128);
    const png = canvas.toBuffer("image/png");
    const maxBytes = png.length - 1;

    const result = await renderImage(canvas, { name: "stats.png", maxBytes });

    expect(result.contentType).toBe("image/jpeg");
    expect(result.name).toBe("stats.jpg");
    expect(result.buffer.length).toBeLessThanOrEqual(maxBytes);
    expect(result.buffer.subarray(0, 2).toString("hex")).toBe("ffd8");

    const decoded = await loadImage(result.buffer);
    expect(decoded.width).toBe(128);
    expect(decoded.height).toBe(128);
    const probe = createCanvas(1, 1).getContext("2d");
    probe.drawImage(decoded, 0, 0, 1, 1);
    expect(Array.from(probe.getImageData(0, 0, 1, 1).data)).not.toEqual([
      0, 0, 0, 255,
    ]);
  });

  it("downscales once when no full-size JPEG fits", async () => {
    const canvas = createNoiseCanvas(256, 256);
    const png = canvas.toBuffer("image/png");
    const full = createCanvas(256, 256);
    full.getContext("2d").drawImage(canvas, 0, 0, 256, 256);
    const small = createCanvas(192, 192);
    small.getContext("2d").drawImage(canvas, 0, 0, 192, 192);
    const fullFloor = full.toBuffer("image/jpeg", { quality: 0.65 }).length;
    const smallFloor = small.toBuffer("image/jpeg", { quality: 0.65 }).length;
    expect(smallFloor).toBeLessThan(fullFloor);
    expect(smallFloor).toBeLessThan(png.length);

    const result = await renderImage(canvas, {
      name: "shop.png",
      maxBytes: smallFloor,
    });

    expect(result.contentType).toBe("image/jpeg");
    const decoded = await loadImage(result.buffer);
    expect(decoded.width).toBe(192);
    expect(decoded.height).toBe(192);
  });

  it("throws ImageTooLargeError when no encoding fits", async () => {
    const canvas = createNoiseCanvas(32, 32);

    const error = await renderImage(canvas, {
      name: "quote.png",
      maxBytes: 1,
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ImageTooLargeError);
    expect((error as ImageTooLargeError).code).toBe("IMAGE_TOO_LARGE");
    expect((error as ImageTooLargeError).maxBytes).toBe(1);
  });

  it("accepts an async renderer source", async () => {
    const png = createNoiseCanvas(16, 16).toBuffer("image/png");

    const result = await renderImage(
      { toBuffer: async () => png },
      { name: "quote.png" },
    );

    expect(result.buffer.equals(png)).toBe(true);
    expect(result.contentType).toBe("image/png");
  });

  it("names the attachment to match its reference", async () => {
    const png = createNoiseCanvas(8, 8).toBuffer("image/png");

    const image = await renderImage(png, { name: "shop.png" });
    const attachment = renderAttachment(image);

    expect(attachment.name).toBe(image.name);
    expect(image.reference).toBe(`attachment://${attachment.name}`);
  });
});
