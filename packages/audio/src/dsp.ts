import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname =
  typeof import.meta.dir === "string"
    ? import.meta.dir
    : dirname(fileURLToPath(import.meta.url));
const dspLibPath = resolve(__dirname, "../native/libaudio_dsp.so");

interface BunFfiRuntime {
  dlopen: typeof import("bun:ffi").dlopen;
  FFIType: typeof import("bun:ffi").FFIType;
  CString: typeof import("bun:ffi").CString;
  ptr: typeof import("bun:ffi").ptr;
}

interface NativeDspLibrary {
  symbols: {
    normalize_title_c(src: number, dest: number, maxLen: number): number;
    calculate_similarity_c(s1: number, s2: number): number;
    logarithmic_volume_c(linearVolume: number): number;
  };
}

let ffi: BunFfiRuntime | null = null;
let nativeLib: NativeDspLibrary | null = null;

if (typeof Bun !== "undefined" && existsSync(dspLibPath)) {
  try {
    const require = createRequire(import.meta.url);
    ffi = require("bun:ffi") as BunFfiRuntime;
    nativeLib = ffi.dlopen(dspLibPath, {
      normalize_title_c: {
        args: [ffi.FFIType.cstring, ffi.FFIType.cstring, ffi.FFIType.i32],
        returns: ffi.FFIType.i32,
      },
      calculate_similarity_c: {
        args: [ffi.FFIType.cstring, ffi.FFIType.cstring],
        returns: ffi.FFIType.i32,
      },
      logarithmic_volume_c: {
        args: [ffi.FFIType.i32],
        returns: ffi.FFIType.i32,
      },
    }) as unknown as NativeDspLibrary;
  } catch (err) {
    console.warn("[audio:dsp] Native C library load warning:", err);
    nativeLib = null;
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
  if (!nativeLib || !ffi) {
    return title
      .toLowerCase()
      .replace(/[([{].*?[)\]}]/g, "")
      .replace(/[^a-z0-9]/g, "")
      .trim();
  }

  scratchSrc.fill(0);
  scratchDest.fill(0);
  scratchSrc.write(title, 0, 511, "utf-8");

  const len = nativeLib.symbols.normalize_title_c(
    ffi.ptr(scratchSrc),
    ffi.ptr(scratchDest),
    512,
  );
  if (len <= 0) return "";
  return new ffi.CString(ffi.ptr(scratchDest)).toString();
}

/**
 * Computes similarity ratio between two titles from 0.0 to 1.0 (100% match).
 * Accelerated via native C Levenshtein & substring analysis.
 */
export function calculateTitleSimilarity(s1: string, s2: string): number {
  if (!nativeLib || !ffi) {
    if (s1 === s2) return 1.0;
    if (s1.length >= 4 && s2.length >= 4 && (s1.includes(s2) || s2.includes(s1))) return 0.95;
    return 0.0;
  }

  scratchS1.fill(0);
  scratchS2.fill(0);
  scratchS1.write(s1, 0, 255, "utf-8");
  scratchS2.write(s2, 0, 255, "utf-8");

  const score = nativeLib.symbols.calculate_similarity_c(
    ffi.ptr(scratchS1),
    ffi.ptr(scratchS2),
  );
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
    return Math.round(((10 ** (linearVolume / 100) - 1) / 9) * 100);
  }

  return nativeLib.symbols.logarithmic_volume_c(linearVolume);
}
