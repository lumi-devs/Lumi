import type {
  AudioQueue,
  AudioTrack,
  FilterPresetName,
  LoopMode,
} from "@lumi/audio";
import { scaleLogarithmicVolume } from "@lumi/audio";
import type { Client, Message, VoiceBasedChannel } from "discord.js";
import type { Player } from "shoukaku";
import {
  applyPlayerFilter,
  getShoukaku,
  getShoukakuPlayer,
  isLavalinkAvailable,
} from "./lavalink.js";
import { getAutoplayTrack, resolvedLavalinkTracks } from "./search.js";
import { createNowPlayingCard } from "./ui.js";

const SessionKey = "activeSessions";
const SessionTtlMs = 2 * 60 * 60 * 1000;

interface PersistedAudioSession {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string | null;
  track: AudioTrack;
  queue: AudioTrack[];
  volume: number;
  loopMode: LoopMode;
  autoplay: boolean;
  savedAt: number;
}

interface SessionDataServices {
  client: Client;
  data?: {
    global(): {
      get<T>(key: string): Promise<T | null>;
      set<T>(
        key: string,
        value: T,
        options?: { ttlMs?: number },
      ): Promise<void>;
    };
  };
}

function extractEncodedTrack(res: unknown): string | null {
  if (!res || typeof res !== "object" || !("data" in res)) return null;
  const { data } = res as { data: unknown };
  if (Array.isArray(data) && data.length > 0) {
    return (data[0] as { encoded: string }).encoded;
  }
  if (data && typeof data === "object" && "encoded" in data) {
    return (data as { encoded: string }).encoded;
  }
  return null;
}

export class GuildVoicePlayer {
  readonly guildId: string;
  private readonly getQueueFn: () => AudioQueue | undefined;
  private lastTrack: AudioTrack | null = null;
  private autoplayEnabled = false;
  private activeChannelId: string | null = null;
  private textChannelId: string | null = null;
  private disconnectTimer: NodeJS.Timeout | null = null;
  private progressTimer: NodeJS.Timeout | null = null;
  private nowPlayingMessage: Message | null = null;
  private trackStartedAt = 0;
  private progressInFlight = false;
  private lastProgressKey = "";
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

  private getServices(): SessionDataServices | undefined {
    const raw = this.servicesGetter?.();
    if (!raw || typeof raw !== "object" || !("client" in raw)) return undefined;
    return raw as SessionDataServices;
  }

  private requireShoukaku() {
    const shoukaku = getShoukaku();
    if (!shoukaku || !isLavalinkAvailable()) {
      throw new Error("Lavalink audio engine is currently unavailable.");
    }
    return shoukaku;
  }

  private async ensurePlayer(
    channelId: string,
    shardId: number,
  ): Promise<Player> {
    const shoukaku = this.requireShoukaku();
    const existing = getShoukakuPlayer(this.guildId);
    if (!existing) {
      const player = await shoukaku.joinVoiceChannel({
        guildId: this.guildId,
        channelId,
        shardId,
        deaf: true,
      });
      this.attachPlayerListeners(player);
      return player;
    }

    const conn = shoukaku.connections.get(this.guildId);
    if (conn && conn.channelId !== channelId) {
      return shoukaku.joinVoiceChannel({
        guildId: this.guildId,
        channelId,
        shardId,
        deaf: true,
      });
    }
    return existing;
  }

  private async announceTrack(queue: AudioQueue): Promise<void> {
    if (!this.textChannelId) return;
    const client = this.getServices()?.client;
    if (!client) return;
    const channel = client.channels.cache.get(this.textChannelId);
    if (channel && "send" in channel && typeof channel.send === "function") {
      const card = createNowPlayingCard(queue.getStats(), this.autoplayEnabled);
      const sent = await channel.send(card).catch(() => null);
      if (sent) {
        this.nowPlayingMessage = sent as Message;
        this.startProgressUpdates();
      }
    }
  }

  setNowPlayingMessage(msg: Message): void {
    this.nowPlayingMessage = msg;
    this.lastProgressKey = "";
    this.startProgressUpdates();
  }

  private startProgressUpdates(delayMs = 15_000): void {
    this.stopProgressUpdates();
    this.progressTimer = setTimeout(() => {
      void this.tickProgressUpdate();
    }, delayMs);
  }

  private async tickProgressUpdate(): Promise<void> {
    const queue = this.getQueueFn();
    const msg = this.nowPlayingMessage;
    const player = getShoukakuPlayer(this.guildId);
    if (queue?.state !== "playing" || !msg?.editable || !player) {
      return;
    }
    if (this.progressInFlight) {
      this.startProgressUpdates(15_000);
      return;
    }

    const pos =
      typeof player.position === "number" && player.position > 0
        ? player.position
        : this.trackStartedAt > 0
          ? Date.now() - this.trackStartedAt
          : 0;
    queue.setPosition(pos);

    const stats = queue.getStats();
    const progressKey = `${stats.currentTrack?.id ?? ""}:${Math.floor(pos / 1000)}:${stats.state}:${stats.queueLength}:${stats.volume}:${stats.loopMode}:${this.autoplayEnabled}`;
    if (progressKey === this.lastProgressKey) {
      this.startProgressUpdates(15_000);
      return;
    }

    this.progressInFlight = true;
    try {
      await msg.edit(createNowPlayingCard(stats, this.autoplayEnabled));
      this.lastProgressKey = progressKey;
      this.startProgressUpdates(15_000);
    } catch (err: unknown) {
      const status = (err as { status?: number })?.status;
      const code = (err as { code?: number })?.code;
      if (code === 10008 || code === 50001) {
        this.stopProgressUpdates();
        return;
      }
      const retryAfterSec = (err as { retryAfter?: number })?.retryAfter;
      const backoffMs =
        status === 429 && typeof retryAfterSec === "number"
          ? Math.max(15_000, Math.ceil(retryAfterSec * 1000) + 1_000)
          : 30_000;
      this.startProgressUpdates(backoffMs);
    } finally {
      this.progressInFlight = false;
    }
  }

  private stopProgressUpdates(): void {
    if (this.progressTimer) {
      clearTimeout(this.progressTimer);
      this.progressTimer = null;
    }
  }

  private attachPlayerListeners(player: Player): void {
    if (this.listenersAttached) return;
    this.listenersAttached = true;

    player.on("end", (reason) => {
      if (reason.reason === "finished" || reason.reason === "loadFailed") {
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
    return this.ensurePlayer(channel.id, channel.guild.shardId);
  }

  private async resolveEncodedTrack(
    player: Player,
    track: AudioTrack,
  ): Promise<string> {
    const preResolved =
      resolvedLavalinkTracks.get(track.id) ??
      resolvedLavalinkTracks.get(track.uri);
    if (preResolved?.encoded) return preResolved.encoded;

    const searches = track.uri.startsWith("http")
      ? [track.uri]
      : [
          `ytmsearch:${track.title} ${track.author}`,
          `ytsearch:${track.title} ${track.author}`,
          `scsearch:${track.title} ${track.author}`,
        ];

    for (const search of searches) {
      try {
        const encoded = extractEncodedTrack(
          await player.node.rest.resolve(search),
        );
        if (encoded) return encoded;
      } catch {
        // Try next prefix
      }
    }

    throw new Error(
      `Track could not be resolved from any audio source: ${track.title}`,
    );
  }

  async playTrack(track: AudioTrack, announce = true): Promise<boolean> {
    this.lastTrack = track;
    this.cancelDisconnect();
    this.requireShoukaku();

    let player = getShoukakuPlayer(this.guildId);
    if (!player) {
      if (!this.activeChannelId) {
        throw new Error("No active voice channel configured for player.");
      }
      player = await this.ensurePlayer(this.activeChannelId, 0);
    }

    const encoded = await this.resolveEncodedTrack(player, track);
    await player.playTrack({ track: { encoded } });

    this.trackStartedAt = Date.now();
    const queue = this.getQueueFn();
    if (announce && queue) void this.announceTrack(queue);
    void this.saveSession(track);
    return true;
  }

  private async updatePersistedSessions(
    mutate: (sessions: Record<string, PersistedAudioSession>) => boolean,
  ): Promise<void> {
    const dataStore = this.getServices()?.data?.global();
    if (!dataStore) return;
    try {
      const existing =
        (await dataStore.get<Record<string, PersistedAudioSession>>(
          SessionKey,
        )) ?? {};
      if (!mutate(existing)) return;
      await dataStore.set(SessionKey, existing, { ttlMs: SessionTtlMs });
    } catch {
      // Best-effort session persistence
    }
  }

  private saveSession(track: AudioTrack): Promise<void> {
    const queue = this.getQueueFn();
    if (!this.activeChannelId || !queue) return Promise.resolve();
    const voiceChannelId = this.activeChannelId;
    return this.updatePersistedSessions((existing) => {
      const stats = queue.getStats();
      existing[this.guildId] = {
        guildId: this.guildId,
        voiceChannelId,
        textChannelId: this.textChannelId,
        track,
        queue: stats.tracks.slice(0, 25),
        volume: stats.volume,
        loopMode: stats.loopMode,
        autoplay: this.autoplayEnabled,
        savedAt: Date.now(),
      };
      return true;
    });
  }

  private clearSession(): Promise<void> {
    return this.updatePersistedSessions((existing) => {
      if (!(this.guildId in existing)) return false;
      delete existing[this.guildId];
      return true;
    });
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
    this.startProgressUpdates(15_000);
    return true;
  }

  setVolume(volume: number): void {
    const player = getShoukakuPlayer(this.guildId);
    if (!player) return;
    const scaled = scaleLogarithmicVolume(Math.max(0, Math.min(100, volume)));
    void player.setFilters({ volume: scaled / 100 });
  }

  async setFilter(presetName: FilterPresetName): Promise<void> {
    const player = getShoukakuPlayer(this.guildId);
    if (player) {
      await applyPlayerFilter(player, presetName);
    }
  }

  stop(): void {
    this.stopProgressUpdates();
    const player = getShoukakuPlayer(this.guildId);
    if (player) void player.stopTrack();
    this.getQueueFn()?.clear();
    void this.clearSession();
    this.scheduleDisconnect();
  }

  destroy(): void {
    this.stopProgressUpdates();
    this.cancelDisconnect();
    void this.clearSession();
    const shoukaku = getShoukaku();
    if (shoukaku) void shoukaku.leaveVoiceChannel(this.guildId);
    this.listenersAttached = false;
    voicePlayers.delete(this.guildId);
  }

  private async tryAutoplay(queue: AudioQueue): Promise<boolean> {
    if (!this.autoplayEnabled) return false;
    try {
      const recommended = await getAutoplayTrack(this.lastTrack);
      if (!recommended) return false;
      queue.enqueue(recommended);
      const autoNext = queue.currentTrack ?? queue.next();
      if (!autoNext) return false;
      void this.playTrack(autoNext).catch((err) => {
        console.error(`[audio:${this.guildId}] Autoplay playback error:`, err);
        this.scheduleDisconnect();
      });
      return true;
    } catch (err) {
      console.warn(`[audio:${this.guildId}] Autoplay resolution error:`, err);
      return false;
    }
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

    if (await this.tryAutoplay(queue)) return;
    this.scheduleDisconnect();
  }

  private scheduleDisconnect(delayMs = 60_000): void {
    this.cancelDisconnect();
    this.disconnectTimer = setTimeout(() => {
      if (!this.getQueueFn()?.currentTrack) {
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

export async function restoreAudioSessions(
  services: SessionDataServices,
  getQueue: (guildId: string) => AudioQueue | undefined,
  getPlayer: (guildId: string) => GuildVoicePlayer,
): Promise<void> {
  const dataStore = services.data?.global();
  if (!dataStore) return;

  const sessions =
    await dataStore.get<Record<string, PersistedAudioSession>>(SessionKey);
  if (!sessions) return;

  const now = Date.now();
  const remaining: Record<string, PersistedAudioSession> = {};

  for (const [guildId, session] of Object.entries(sessions)) {
    if (now - session.savedAt > SessionTtlMs) continue;

    const guild = services.client.guilds.cache.get(guildId);
    const channel = guild?.channels.cache.get(session.voiceChannelId);
    if (!channel?.isVoiceBased()) continue;

    const hasListeners = channel.members.some((m) => !m.user.bot);
    if (!hasListeners) continue;

    try {
      const queue = getQueue(guildId);
      if (!queue) continue;
      queue.setVolume(session.volume);
      queue.setLoopMode(session.loopMode);
      queue.enqueue([session.track, ...session.queue]);
      const current = queue.next();
      if (!current) continue;

      const voicePlayer = getPlayer(guildId);
      voicePlayer.setServicesGetter(() => services);
      voicePlayer.setAutoplay(session.autoplay);
      if (session.textChannelId) {
        voicePlayer.setTextChannelId(session.textChannelId);
      }

      await voicePlayer.connect(channel);
      await voicePlayer.playTrack(current, true);
      remaining[guildId] = session;
    } catch (err) {
      console.warn(`[audio:${guildId}] Session restore failed:`, err);
    }
  }

  await dataStore
    .set(SessionKey, remaining, { ttlMs: SessionTtlMs })
    .catch(() => undefined);
}
