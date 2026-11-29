import { dlopen, FFIType, CString, ptr, type Library } from "bun:ffi";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const __dirname = typeof import.meta.dir === "string" ? import.meta.dir : dirname(fileURLToPath(import.meta.url));
const dspLibPath = resolve(__dirname, "../native/libaudio_dsp.so");

const dspSymbols = {
  normalize_title_c: {
    args: [FFIType.cstring, FFIType.cstring, FFIType.i32],
    returns: FFIType.i32,
  },
  calculate_similarity_c: {
    args: [FFIType.cstring, FFIType.cstring],
    returns: FFIType.i32,
  },
  logarithmic_volume_c: {
    args: [FFIType.i32],
    returns: FFIType.i32,
  },
} as const;

type AudioDspLibrary = Library<typeof dspSymbols>;

let nativeLib: AudioDspLibrary | null = null;

if (existsSync(dspLibPath)) {
  try {
    nativeLib = dlopen(dspLibPath, dspSymbols);
  } catch (err) {
    console.warn("[audio:dsp] Native C library load warning:", err);
  }
}

// Reusable scratch buffers to eliminate memory allocations in hot paths
const scratchSrc = Buffer.alloc(512);
const scratchDest = Buffer.alloc(512);
const scratchS1 = Buffer.alloc(256);
const scratchS2 = Buffer.alloc(256);

/**
 * Normalizes an audio track title by stripping bracketed metadata like:
 * "(Official Music Video)", "[Remix]", "(Live at Wembley)", "{Audio}",
 * lowering case, and removing non-alphanumeric characters.
 * Accelerated via native C ABI.
 */
export function normalizeTitle(title: string): string {
  if (!nativeLib) {
    return title
      .toLowerCase()
      .replace(/[\(\[\{].*?[\)\]\}]/g, "")
      .replace(/[^a-z0-9]/g, "")
      .trim();
  }

  scratchSrc.fill(0);
  scratchDest.fill(0);
  scratchSrc.write(title, 0, 511, "utf-8");

  const len = nativeLib.symbols.normalize_title_c(ptr(scratchSrc), ptr(scratchDest), 512);
  if (len <= 0) return "";
  return new CString(ptr(scratchDest)).toString();
}

/**
 * Computes similarity ratio between two titles from 0.0 to 1.0 (100% match).
 * Accelerated via native C Levenshtein & substring analysis.
 */
export function calculateTitleSimilarity(s1: string, s2: string): number {
  if (!nativeLib) {
    if (s1 === s2) return 1.0;
    if (s1.length >= 4 && s2.length >= 4 && (s1.includes(s2) || s2.includes(s1))) return 0.95;
    return 0.0;
  }

  scratchS1.fill(0);
  scratchS2.fill(0);
  scratchS1.write(s1, 0, 255, "utf-8");
  scratchS2.write(s2, 0, 255, "utf-8");

  const score = nativeLib.symbols.calculate_similarity_c(ptr(scratchS1), ptr(scratchS2));
  return score / 1000.0;
}

/**
 * Computes human logarithmic loudness scaling from linear volume (0-100).
 * Accelerated via native C math library.
 */
export function scaleLogarithmicVolume(linearVolume: number): number {
  if (!nativeLib) {
    if (linearVolume <= 0) return 0;
    if (linearVolume >= 100) return 100;
    return Math.round(((Math.pow(10, linearVolume / 100) - 1) / 9) * 100);
  }

  return nativeLib.symbols.logarithmic_volume_c(linearVolume);
}
