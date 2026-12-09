import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { registerFont } from "canvas";

const FontEndpoint = "https://fonts.googleapis.com/css2";
const FontTimeoutMs = 30_000;
const PrimaryFamily = "M PLUS Rounded 1c";

const ScriptFamilies: ReadonlyArray<readonly [RegExp, string]> = [
  [/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, "Noto Sans JP"],
  [/[\p{Script=Hangul}]/u, "Nanum Gothic"],
  [/[\p{Script=Arabic}]/u, "IBM Plex Sans Arabic"],
  [/[\p{Script=Thai}]/u, "Noto Sans Thai"],
];

const registered = new Set<string>();
const pending = new Map<string, Promise<boolean>>();
const warned = new Set<string>();

export async function ensureQuoteFonts(text: string): Promise<void> {
  const families = [PrimaryFamily];
  for (const [script, family] of ScriptFamilies) {
    if (script.test(text) && !families.includes(family)) families.push(family);
  }
  await Promise.all(families.map(ensureFamily));
}

async function ensureFamily(family: string): Promise<boolean> {
  if (registered.has(family)) return true;

  const existing = pending.get(family);
  if (existing) return existing;

  const task = downloadFamily(family)
    .then((ok) => {
      if (ok) registered.add(family);
      return ok;
    })
    .finally(() => pending.delete(family));

  pending.set(family, task);
  return task;
}

async function downloadFamily(family: string): Promise<boolean> {
  const path = join(cacheDir(), `${slugFor(family)}.ttf`);

  if (isUsable(path)) {
    if (register(path, family)) return true;
    await unlink(path).catch(() => undefined);
  }

  try {
    const url = await resolveFontUrl(family);
    if (!url) {
      warnOnce(
        family,
        `[quote] Google Fonts did not return a TrueType file for ${family}; falling back to system fonts.`,
      );
      return false;
    }

    const response = await fetch(url, {
      signal: AbortSignal.timeout(FontTimeoutMs),
    });
    if (!response.ok) {
      throw new Error(`font download failed with HTTP ${response.status}`);
    }

    await writeAtomically(path, Buffer.from(await response.arrayBuffer()));
    return register(path, family);
  } catch (error) {
    warnOnce(
      family,
      `[quote] could not install ${family}; falling back to system fonts: ${String(error)}`,
    );
    return false;
  }
}

async function resolveFontUrl(family: string): Promise<string | null> {
  const response = await fetch(
    `${FontEndpoint}?family=${encodeURIComponent(family)}`,
    { signal: AbortSignal.timeout(FontTimeoutMs) },
  );
  if (!response.ok) {
    throw new Error(`font lookup failed with HTTP ${response.status}`);
  }

  const css = await response.text();
  return /url\((https:\/\/[^)]+\.(?:ttf|otf))\)/.exec(css)?.[1] ?? null;
}

function register(path: string, family: string): boolean {
  try {
    registerFont(path, { family });
    return true;
  } catch (error) {
    warnOnce(
      family,
      `[quote] could not register ${family}; falling back to system fonts: ${String(error)}`,
    );
    return false;
  }
}

function cacheDir(): string {
  return (
    process.env.MIQ_FONT_CACHE_DIR ??
    join(process.cwd(), "data", "makeitaquote", "fonts")
  );
}

function slugFor(family: string): string {
  return family.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function isUsable(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).size > 0;
  } catch {
    return false;
  }
}

async function writeAtomically(path: string, bytes: Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "w");

  try {
    await handle.write(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    if (!isUsable(path)) throw error;
  }
}

function warnOnce(family: string, message: string): void {
  if (warned.has(family)) return;
  warned.add(family);
  console.warn(message);
}
