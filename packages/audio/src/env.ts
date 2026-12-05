export type AudioEngine = "lavalink" | "nodelink";

export interface AudioNodeEnv {
  name: string;
  host: string;
  port: number;
  password: string;
  secure: boolean;
}

export interface AudioEnvConfig {
  /** Global kill-switch for the audio module (defaults to false). */
  enabled: boolean;
  /** Audio backend engine ("nodelink" by default, or "lavalink"). */
  engine: AudioEngine;
  /** Whether Lumi should auto-start and manage the local audio server process. */
  managed: boolean;
  host: string;
  port: number;
  password: string;
  secure: boolean;
  /** Enables NodeLink multi-worker clustering when engine is "nodelink" (defaults to false for lower RAM). */
  nodelinkCluster: boolean;
  /** Configured Shoukaku audio nodes (parsed from AUDIO_NODES or primary node). */
  nodes: AudioNodeEnv[];
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return fallback;
}

/** Returns whether Lumi's music/audio subsystem is globally enabled via LUMI_MUSIC_ENABLED. */
export function isMusicEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return parseBool(env.LUMI_MUSIC_ENABLED, false);
}

function parseAudioNodes(
  raw: string | undefined,
  primary: AudioNodeEnv,
  includePrimary: boolean,
): AudioNodeEnv[] {
  const entries = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (entries.length === 0) return [primary];

  const nodes: AudioNodeEnv[] = includePrimary ? [primary] : [];
  const seen = new Set(nodes.map((n) => `${n.host}:${n.port}`));

  for (const [idx, entry] of entries.entries()) {
    const atIdx = entry.indexOf("@");
    const name = atIdx > 0 ? entry.slice(0, atIdx).trim() : `node-${idx + 1}`;
    const rest = atIdx >= 0 ? entry.slice(atIdx + 1) : entry;
    const [rawHost, rawPort, rawPassword, rawSecure] = rest.split(":");
    const host = rawHost?.trim();
    if (!host) continue;

    const parsedPort = Number.parseInt(rawPort ?? "2333", 10);
    const port =
      Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 2333;
    const key = `${host}:${port}`;
    if (seen.has(key)) continue;

    seen.add(key);
    nodes.push({
      name: name || `node-${idx + 1}`,
      host,
      port,
      password: rawPassword?.trim() || primary.password,
      secure: parseBool(rawSecure, primary.secure),
    });
  }

  return nodes.length > 0 ? nodes : [primary];
}

/** Resolves audio environment variables with safe production defaults. */
export function resolveAudioEnv(
  env: Record<string, string | undefined> = process.env,
): AudioEnvConfig {
  const rawEngine = env.AUDIO_ENGINE?.trim().toLowerCase();
  const engine: AudioEngine =
    rawEngine === "lavalink" ? "lavalink" : "nodelink";
  const parsedPort = Number.parseInt(env.LAVALINK_PORT ?? "2333", 10);
  const managed = parseBool(env.AUTO_START_LOCAL_AUDIO_SERVER, false);
  const host = env.LAVALINK_HOST?.trim() || "127.0.0.1";
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 2333;
  const password = env.LAVALINK_PASSWORD || "youshallnotpass";
  const secure = parseBool(env.LAVALINK_SECURE, false);

  const primary: AudioNodeEnv = {
    name: "primary-node",
    host,
    port,
    password,
    secure,
  };

  return {
    enabled: isMusicEnabled(env),
    engine,
    managed,
    host,
    port,
    password,
    secure,
    nodelinkCluster: parseBool(env.NODELINK_CLUSTER, false),
    nodes: parseAudioNodes(env.AUDIO_NODES, primary, managed),
  };
}
