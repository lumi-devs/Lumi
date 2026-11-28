import type { AudioQueue, AudioTrack, FilterPresetName } from "@lumi/audio";
import type { VoiceBasedChannel } from "discord.js";
import {
  applyPlayerFilter,
  getLavalinkManager,
  isLavalinkAvailable,
} from "./lavalink.js";
import { getAutoplayTrack } from "./search.js";

export class GuildVoicePlayer {
  readonly guildId: string;
  private readonly getQueueFn: () => AudioQueue | undefined;
  private lastTrack: AudioTrack | null = null;
  private autoplayEnabled = false;
  private twentyFourSeven = false;
  private activeChannelId: string | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;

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

  set24_7(enabled: boolean): void {
    this.twentyFourSeven = enabled;
    if (enabled) {
      this.cancelDisconnect();
    }
  }

  is24_7(): boolean {
    return this.twentyFourSeven;
  }

  async connect(channel: VoiceBasedChannel): Promise<void> {
    this.activeChannelId = channel.id;
    this.cancelDisconnect();

    const lavalink = getLavalinkManager();
    if (!lavalink || !isLavalinkAvailable()) {
      throw new Error("Lavalink audio engine is currently unavailable.");
    }

    let lPlayer = lavalink.getPlayer(this.guildId);
    if (!lPlayer) {
      lPlayer = lavalink.createPlayer({
        guildId: this.guildId,
        voiceChannelId: channel.id,
        volume: 100,
        selfDeaf: true,
      });
    }

    if (!lPlayer.connected || lPlayer.voiceChannelId !== channel.id) {
      lPlayer.voiceChannelId = channel.id;
      await lPlayer.connect();
    }
  }

  async playTrack(track: AudioTrack, queue: AudioQueue): Promise<boolean> {
    this.lastTrack = track;
    this.cancelDisconnect();

    const lavalink = getLavalinkManager();
    if (!lavalink || !isLavalinkAvailable()) {
      throw new Error("Lavalink audio node is unavailable.");
    }

    let lPlayer = lavalink.getPlayer(this.guildId);
    if (!lPlayer) {
      if (!this.activeChannelId) {
        throw new Error("No active voice channel configured for player.");
      }
      lPlayer = lavalink.createPlayer({
        guildId: this.guildId,
        voiceChannelId: this.activeChannelId,
        volume: queue.volume,
        selfDeaf: true,
      });
      await lPlayer.connect();
    }

    const searchQuery = track.uri.startsWith("http")
      ? track.uri
      : `ytmsearch:${track.title} ${track.author}`;

    const res = await lPlayer.search(
      { query: searchQuery },
      { id: track.requesterId },
    );

    if (!res || !res.tracks.length) {
      // Fallback search by title and artist
      const fallbackRes = await lPlayer.search(
        { query: `ytmsearch:${track.title} ${track.author}` },
        { id: track.requesterId },
      );
      if (!fallbackRes || !fallbackRes.tracks.length) {
        throw new Error(`Track could not be resolved: ${track.title}`);
      }
      await lPlayer.queue.add(fallbackRes.tracks[0]!);
    } else {
      await lPlayer.queue.add(res.tracks[0]!);
    }

    if (!lPlayer.playing && !lPlayer.paused) {
      await lPlayer.play();
    }

    return true;
  }

  pause(): boolean {
    const lPlayer = getLavalinkManager()?.getPlayer(this.guildId);
    if (!lPlayer) return false;
    void lPlayer.pause();
    return true;
  }

  resume(): boolean {
    const lPlayer = getLavalinkManager()?.getPlayer(this.guildId);
    if (!lPlayer) return false;
    void lPlayer.resume();
    return true;
  }

  setVolume(volume: number): void {
    const lPlayer = getLavalinkManager()?.getPlayer(this.guildId);
    if (lPlayer) {
      void lPlayer.setVolume(Math.max(0, Math.min(200, volume)));
    }
  }

  async setFilter(presetName: FilterPresetName): Promise<void> {
    const lPlayer = getLavalinkManager()?.getPlayer(this.guildId);
    if (lPlayer) {
      await applyPlayerFilter(lPlayer, presetName);
    }
  }

  stop(): void {
    const lPlayer = getLavalinkManager()?.getPlayer(this.guildId);
    if (lPlayer) {
      void lPlayer.stopPlaying();
      lPlayer.queue.tracks.length = 0;
    }
    this.lastTrack = null;
    const queue = this.getQueueFn();
    if (queue) {
      queue.clear();
    }
    if (!this.twentyFourSeven) {
      this.scheduleDisconnect();
    }
  }

  destroy(): void {
    this.cancelDisconnect();
    const lPlayer = getLavalinkManager()?.getPlayer(this.guildId);
    if (lPlayer) {
      void lPlayer.destroy();
    }
    voicePlayers.delete(this.guildId);
  }

  async handleTrackEnd(): Promise<void> {
    const queue = this.getQueueFn();
    if (!queue) return;
    const next = queue.next();
    if (next) {
      void this.playTrack(next, queue);
      return;
    }

    // Autoplay logic if queue is empty
    if (this.autoplayEnabled && this.lastTrack) {
      try {
        const recommended = await getAutoplayTrack(this.lastTrack);
        if (recommended) {
          queue.enqueue(recommended);
          const autoNext = queue.next();
          if (autoNext) {
            void this.playTrack(autoNext, queue);
            return;
          }
        }
      } catch (err) {
        console.warn(`[audio:${this.guildId}] Autoplay resolution error:`, err);
      }
    }

    if (!this.twentyFourSeven) {
      this.scheduleDisconnect();
    }
  }

  private scheduleDisconnect(delayMs = 60_000): void {
    this.cancelDisconnect();
    this.disconnectTimer = setTimeout(() => {
      const queue = this.getQueueFn();
      if (!this.twentyFourSeven && (!queue || !queue.currentTrack)) {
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
