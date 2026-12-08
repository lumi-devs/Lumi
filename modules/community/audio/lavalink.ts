import type { Client } from "discord.js";
import { Connectors, type Node, type Player, Shoukaku } from "shoukaku";
import { resolveAudioEnv } from "./lib/env.js";
import { type FilterPresetName, FilterPresets } from "./lib/filters.js";

let shoukakuInstance: Shoukaku | null = null;

const nodeUrlMap = new Map<string, string>();
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
let watchdog: ReturnType<typeof setInterval> | null = null;

const ConnectedState = 1;
const WatchdogIntervalMs = 30_000;

function clearReconnectTimer(name: string): void {
  const timer = reconnectTimers.get(name);
  if (timer) {
    clearTimeout(timer);
    reconnectTimers.delete(name);
  }
}

function scheduleReconnect(name: string, delayMs = 15_000): void {
  if (!shoukakuInstance || reconnectTimers.has(name)) return;
  const timer = setTimeout(() => {
    reconnectTimers.delete(name);
    const node = shoukakuInstance?.nodes.get(name);
    if (!node || node.state === ConnectedState) return;
    if (node.state === 0) {
      // A connection attempt is already in flight; check again shortly.
      scheduleReconnect(name, 10_000);
      return;
    }
    void node.connect().catch((err: unknown) => {
      console.warn(
        `[shoukaku] Node "${name}" reconnect attempt failed:`,
        err instanceof Error ? err.message : String(err),
      );
      scheduleReconnect(name);
    });
  }, delayMs);
  timer.unref();
  reconnectTimers.set(name, timer);
}

/** Reconnects any node that fell behind, even after the library gives up. */
function watchNodes(): void {
  if (!shoukakuInstance) return;
  for (const [name, node] of shoukakuInstance.nodes) {
    if (node.state !== ConnectedState) scheduleReconnect(name);
  }
}

export function isLavalinkAvailable(): boolean {
  if (!shoukakuInstance) return false;
  return [...shoukakuInstance.nodes.values()].some(
    (n) => n.state === ConnectedState,
  );
}

export function initLavalink(
  client: Client,
  connectImmediately = true,
): Shoukaku {
  if (shoukakuInstance) return shoukakuInstance;

  const { nodes: envNodes } = resolveAudioEnv();

  const nodes = envNodes.map((n) => ({
    name: n.name,
    url: `${n.host}:${n.port}`,
    auth: n.password,
    secure: n.secure,
  }));
  for (const n of nodes) {
    nodeUrlMap.set(n.name, n.url);
  }

  shoukakuInstance = new Shoukaku(
    new Connectors.DiscordJS(client),
    connectImmediately ? nodes : [],
    {
      resume: true,
      resumeTimeout: 60,
      resumeByLibrary: true,
      reconnectTries: 10,
      reconnectInterval: 5,
      restTimeout: 10000,
      moveOnDisconnect: true,
      userAgent: "LumiMusicBot/2.0 (Shoukaku)",
    },
  );

  shoukakuInstance.on("ready", (name) => {
    clearReconnectTimer(name);
    console.log(
      `[shoukaku] Node "${name}" connected at ${nodeUrlMap.get(name) ?? "unknown"}`,
    );
  });

  shoukakuInstance.on("disconnect", (name, count) => {
    console.warn(
      `[shoukaku] Node "${name}" disconnected. Players moved: ${count}`,
    );
    scheduleReconnect(name);
  });

  shoukakuInstance.on("error", (name, error) => {
    console.error(`[shoukaku] Node "${name}" error:`, error.message);
    scheduleReconnect(name);
  });

  watchdog = setInterval(watchNodes, WatchdogIntervalMs);
  watchdog.unref();

  return shoukakuInstance;
}

export function connectAudioNodes(): void {
  if (!shoukakuInstance) return;
  const { nodes } = resolveAudioEnv();
  for (const n of nodes) {
    if (shoukakuInstance.nodes.has(n.name)) continue;
    const url = `${n.host}:${n.port}`;
    nodeUrlMap.set(n.name, url);
    shoukakuInstance.addNode({
      name: n.name,
      url,
      auth: n.password,
      secure: n.secure,
    });
  }
}

export function getShoukaku(): Shoukaku | null {
  return shoukakuInstance;
}

export function getShoukakuNode(): Node | null {
  if (!shoukakuInstance) return null;
  return (
    shoukakuInstance.getIdealNode() ??
    [...shoukakuInstance.nodes.values()].find(
      (n) => n.state === ConnectedState,
    ) ??
    null
  );
}

export function getShoukakuPlayer(guildId: string): Player | null {
  if (!shoukakuInstance) return null;
  return shoukakuInstance.players.get(guildId) ?? null;
}

export function destroyLavalink(): void {
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = null;
  }
  for (const timer of reconnectTimers.values()) {
    clearTimeout(timer);
  }
  reconnectTimers.clear();
  nodeUrlMap.clear();
  if (!shoukakuInstance) return;
  for (const node of shoukakuInstance.nodes.values()) {
    node.disconnect(1000, "Module unloaded");
  }
  shoukakuInstance.removeAllListeners();
  shoukakuInstance = null;
}

const BASE_RESET_FILTERS = {
  equalizer: FilterPresets.clear.equalizer ?? [],
  timescale: FilterPresets.clear.timescale,
  rotation: FilterPresets.clear.rotation,
  tremolo: FilterPresets.clear.tremolo,
  vibrato: FilterPresets.clear.vibrato,
  karaoke: FilterPresets.clear.karaoke,
};

export async function applyPlayerFilter(
  player: Player,
  filterName: FilterPresetName,
): Promise<void> {
  const preset = FilterPresets[filterName];
  if (!preset) return;

  const payload = { ...BASE_RESET_FILTERS };

  if (filterName !== "clear") {
    if (preset.equalizer) payload.equalizer = preset.equalizer;
    if (preset.timescale) payload.timescale = preset.timescale;
    if (preset.tremolo) payload.tremolo = preset.tremolo;
    if (preset.vibrato) payload.vibrato = preset.vibrato;
    if (preset.rotation) payload.rotation = preset.rotation;
    if (preset.karaoke) payload.karaoke = preset.karaoke;
  }

  await player.setFilters(payload);
}
