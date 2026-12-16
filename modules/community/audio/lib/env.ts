export interface AudioNodeEnv {
  name: string;
  host: string;
  port: number;
  password: string;
  secure: boolean;
}

export interface AudioEnvConfig {
  host: string;
  port: number;
  password: string;
  secure: boolean;
  /** Configured Shoukaku Lavalink v4 nodes (parsed from AUDIO_NODES or primary node). */
  nodes: AudioNodeEnv[];
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return fallback;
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

/** Resolves Lavalink v4 environment variables with safe defaults. */
export function resolveAudioEnv(
  env: Record<string, string | undefined> = process.env,
): AudioEnvConfig {
  const parsedPort = Number.parseInt(env.LAVALINK_PORT ?? "2333", 10);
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
    host,
    port,
    password,
    secure,
    nodes: parseAudioNodes(env.AUDIO_NODES, primary, false),
  };
}
