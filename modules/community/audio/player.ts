import type { AudioQueue, AudioTrack, FilterPresetName } from "@lumi/audio";
import { scaleLogarithmicVolume } from "@lumi/audio";
import type { Client, VoiceBasedChannel } from "discord.js";
import {
  applyPlayerFilter,
  getShoukaku,
  getShoukakuPlayer,
  isLavalinkAvailable,
} from "./lavalink.js";
import { getAutoplayTrack, resolvedLavalinkTracks } from "./search.js";
import { createNowPlayingCard } from "./ui.js";
import type { Player } from "shoukaku";

export class GuildVoicePlayer {
  readonly guildId: string;
  private readonly getQueueFn: () => AudioQueue | undefined;
  private lastTrack: AudioTrack | null = null;
  private autoplayEnabled = false;
  private activeChannelId: string | null = null;
  private textChannelId: string | null = null;
  private disconnectTimer: NodeJS.Timeout | null = null;
  private listenersAttached = false;
  private servicesGetter?: () => unknown;

  constructor(guildId: string, getQueueFn: () => AudioQueue | undefined) {
    this.guildId = guildId;
    this.getQueueFn = getQueueFn;
  }

  setAutoplay(enabled: boolean): void {
    this.autoplayEnabled = enabled;
  }

  isAutoplayEnabled(): boolean {
    return this.autoplayEnabled;
  }

  getLastTrack(): AudioTrack | null {
    return this.lastTrack;
  }
  setTextChannelId(id: string): void {
    this.textChannelId = id;
  }

  setServicesGetter(fn: () => unknown): void {
    this.servicesGetter = fn;
  }

  private async announceTrack(queue: AudioQueue): Promise<void> {
    if (!this.textChannelId || !this.servicesGetter) return;
    const rawServices = this.servicesGetter();
    if (!rawServices || typeof rawServices !== "object" || !("client" in rawServices)) return;
    const client = (rawServices as { client: Client }).client;
    const channel = client.channels.cache.get(this.textChannelId);
    if (channel && "send" in channel && typeof channel.send === "function") {
      const card = createNowPlayingCard(queue.getStats(), this.autoplayEnabled);
      await channel.send(card).catch(() => undefined);
    }
  }

  private attachPlayerListeners(player: Player): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;

    player.on("end", (reason) => {
      if (reason.reason === "finished") {
        void this.handleTrackEnd();
      }
    });

    player.on("exception", (err) => {
      console.error(`[shoukaku:${this.guildId}] Track exception:`, err);
      void this.handleTrackEnd();
    });

    player.on("closed", () => {
      this.listenersAttached = false;
    });
  }

  async connect(channel: VoiceBasedChannel): Promise<Player> {
    this.activeChannelId = channel.id;
    this.cancelDisconnect();

    const shoukaku = getShoukaku();
    if (!shoukaku || !isLavalinkAvailable()) {
      throw new Error("Lavalink audio engine is currently unavailable.");
    }

    let player = getShoukakuPlayer(this.guildId);
    if (!player) {
      player = await shoukaku.joinVoiceChannel({
        guildId: this.guildId,
        channelId: channel.id,
        shardId: channel.guild.shardId,
        deaf: true,
      });
      this.attachPlayerListeners(player);
    } else {
      const conn = shoukaku.connections.get(this.guildId);
      if (conn && conn.channelId !== channel.id) {
        player = await shoukaku.joinVoiceChannel({
          guildId: this.guildId,
          channelId: channel.id,
          shardId: channel.guild.shardId,
          deaf: true,
        });
      }
    }

    return player;
  }

  async playTrack(track: AudioTrack): Promise<boolean> {
    this.lastTrack = track;
    this.cancelDisconnect();

    const shoukaku = getShoukaku();
    if (!shoukaku || !isLavalinkAvailable()) {
      throw new Error("Lavalink audio node is unavailable.");
    }

    let player = getShoukakuPlayer(this.guildId);
    if (!player) {
      if (!this.activeChannelId) {
        throw new Error("No active voice channel configured for player.");
      }
      player = await shoukaku.joinVoiceChannel({
        guildId: this.guildId,
        channelId: this.activeChannelId,
        shardId: 0,
        deaf: true,
      });
      this.attachPlayerListeners(player);
    }

    const preResolved = resolvedLavalinkTracks.get(track.id) ?? resolvedLavalinkTracks.get(track.uri);
    if (preResolved) {
      const encoded = preResolved.encoded ?? preResolved.track;
      if (encoded) {
        await player.playTrack({ track: { encoded } });
        const q = this.getQueueFn();
        if (q) void this.announceTrack(q);
        return true;
      }
    }

    const node = player.node;
    const isUrl = track.uri.startsWith("http");
    const searches = isUrl
      ? [track.uri]
      : [
          `ytmsearch:${track.title} ${track.author}`,
          `ytsearch:${track.title} ${track.author}`,
          `scsearch:${track.title} ${track.author}`,
        ];

    let resolvedEncoded: string | null = null;
    for (const search of searches) {
      try {
        const res = await node.rest.resolve(search);
        if (res && "data" in res) {
          if (Array.isArray(res.data) && res.data.length > 0) {
            resolvedEncoded = res.data[0].encoded;
            break;
          } else if (res.data && typeof res.data === "object" && "encoded" in res.data) {
            resolvedEncoded = (res.data as { encoded: string }).encoded;
            break;
          }
        }
      } catch {
        // Try next prefix
      }
    }

    if (!resolvedEncoded) {
      throw new Error(`Track could not be resolved from any audio source: ${track.title}`);
    }

    await player.playTrack({ track: { encoded: resolvedEncoded } });
    const q = this.getQueueFn();
    if (q) void this.announceTrack(q);
    return true;
  }

  pause(): boolean {
    const player = getShoukakuPlayer(this.guildId);
    if (!player) return false;
    void player.setPaused(true);
    return true;
  }

  resume(): boolean {
    const player = getShoukakuPlayer(this.guildId);
    if (!player) return false;
    void player.setPaused(false);
    return true;
  }

  setVolume(volume: number): void {
    const player = getShoukakuPlayer(this.guildId);
    if (player) {
      const scaled = scaleLogarithmicVolume(Math.max(0, Math.min(100, volume)));
      void player.setFilters({ volume: scaled / 100 });
    }
  }

  async setFilter(presetName: FilterPresetName): Promise<void> {
    const player = getShoukakuPlayer(this.guildId);
    if (player) {
      await applyPlayerFilter(player, presetName);
    }
  }

  stop(): void {
    const player = getShoukakuPlayer(this.guildId);
    if (player) {
      void player.stopTrack();
    }
    this.lastTrack = null;
    const queue = this.getQueueFn();
    if (queue) {
      queue.clear();
    }
    this.scheduleDisconnect();
  }

  destroy(): void {
    this.cancelDisconnect();
    const shoukaku = getShoukaku();
    if (shoukaku) {
      void shoukaku.leaveVoiceChannel(this.guildId);
    }
    this.listenersAttached = false;
    voicePlayers.delete(this.guildId);
  }

  async handleTrackEnd(): Promise<void> {
    const queue = this.getQueueFn();
    if (!queue) return;
    const next = queue.next();
    if (next) {
      void this.playTrack(next).catch((err) => {
        console.error(`[audio:${this.guildId}] Failed to play track:`, err);
        void this.handleTrackEnd();
      });
      return;
    }

    // Autoplay logic if queue is empty
    if (this.autoplayEnabled) {
      try {
        const recommended = await getAutoplayTrack(this.lastTrack);
        if (recommended) {
          queue.enqueue(recommended);
          const autoNext = queue.currentTrack ?? queue.next();
          if (autoNext) {
            void this.playTrack(autoNext).catch((err) => {
              console.error(`[audio:${this.guildId}] Autoplay playback error:`, err);
              this.scheduleDisconnect();
            });
            return;
          }
        }
      } catch (err) {
        console.warn(`[audio:${this.guildId}] Autoplay resolution error:`, err);
      }
    }

    this.scheduleDisconnect();
  }

  private scheduleDisconnect(delayMs = 60_000): void {
    this.cancelDisconnect();
    this.disconnectTimer = setTimeout(() => {
      const queue = this.getQueueFn();
      if (!queue || !queue.currentTrack) {
        this.destroy();
      }
    }, delayMs);
  }

  private cancelDisconnect(): void {
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }
}

const voicePlayers = new Map<string, GuildVoicePlayer>();

export function getGuildVoicePlayer(
  guildId: string,
  getQueueFn: () => AudioQueue | undefined,
): GuildVoicePlayer {
  let player = voicePlayers.get(guildId);
  if (!player) {
    player = new GuildVoicePlayer(guildId, getQueueFn);
    voicePlayers.set(guildId, player);
  }
  return player;
}

export function destroyVoicePlayer(guildId: string): void {
  const player = voicePlayers.get(guildId);
  if (player) {
    player.destroy();
  }
}

export function clearAllVoicePlayers(): void {
  for (const player of voicePlayers.values()) {
    player.destroy();
  }
  voicePlayers.clear();
}
