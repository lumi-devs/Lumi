import type { ModuleServices } from "@lumi/module-kit";
import { clamp } from "@lumi/module-kit";
import type { Message, VoiceBasedChannel } from "discord.js";
import type { Player } from "shoukaku";
import { AudioModuleName } from "./constants.js";
import {
  applyPlayerFilter,
  getShoukaku,
  getShoukakuPlayer,
  isLavalinkAvailable,
} from "./lavalink.js";
import type { FilterPresetName } from "./lib/filters.js";
import type { AudioQueue } from "./lib/queue.js";
import type { AudioTrack, LoopMode } from "./lib/types.js";
import {
  getAutoplayTrack,
  prefetchAutoplayPool,
  resolvedLavalinkTracks,
} from "./search.js";
import { createNowPlayingCard } from "./ui.js";

const SessionKey = "activeSession";
const SessionTtlMs = 2 * 60 * 60 * 1000;
const VolumeKey = "volume";
const VolumeTtlMs = 7 * 24 * 60 * 60 * 1000;
const DefaultAutoDisconnectMs = 60_000;
const AutoplayPrefetchLeadMs = 20_000;
const SessionSaveIntervalMs = 60_000;

/** Lavalink expresses volume 0-1000 where 100 is the original loudness. */
function toLavalinkVolume(volume: number): number {
  return Math.round(clamp(volume, 0, 100) * 10);
}

interface PersistedAudioSession {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string | null;
  track: AudioTrack;
  queue: AudioTrack[];
  volume: number;
  loopMode: LoopMode;
  autoplay: boolean;
  positionMs: number;
  savedAt: number;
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
  private autoDisconnectDelayMs = DefaultAutoDisconnectMs;
  private disconnectTimer: NodeJS.Timeout | null = null;
  private progressTimer: NodeJS.Timeout | null = null;
  private autoplayPrefetchTimer: NodeJS.Timeout | null = null;
  private nowPlayingMessage: Message | null = null;
  private trackStartedAt = 0;
  private lastSessionSaveAt = 0;
  private progressInFlight = false;
  private lastProgressKey = "";
  private autoPaused = false;
  private stuckInFlight = false;
  private syncedPlayer: Player | null = null;
  private readonly listeningPlayers = new WeakSet<Player>();
  private readonly recentTitles: string[] = [];
  private servicesGetter?: () => ModuleServices;

  constructor(guildId: string, getQueueFn: () => AudioQueue | undefined) {
    this.guildId = guildId;
    this.getQueueFn = getQueueFn;
  }

  setAutoplay(enabled: boolean): void {
    this.autoplayEnabled = enabled;
    if (enabled) {
      this.scheduleAutoplayPrefetch(this.lastTrack);
    } else {
      this.cancelAutoplayPrefetch();
    }
  }

  isAutoplayEnabled(): boolean {
    return this.autoplayEnabled;
  }

  getLastTrack(): AudioTrack | null {
    return this.lastTrack;
  }

  isConnected(): boolean {
    return Boolean(getShoukakuPlayer(this.guildId)) || Boolean(this.activeChannelId);
  }

  setAutoDisconnectDelay(delayMs: number): void {
    this.autoDisconnectDelayMs = Math.max(1_000, Math.round(delayMs));
  }

  setTextChannelId(id: string): void {
    this.textChannelId = id;
  }

  setServicesGetter(fn: () => ModuleServices): void {
    this.servicesGetter = fn;
  }

  private getServices(): ModuleServices | undefined {
    return this.servicesGetter?.();
  }

  private log(
    level: "info" | "warn" | "error",
    message: string,
    meta?: unknown,
  ): void {
    const logger = this.getServices()?.observability.logger;
    if (logger) {
      logger[level](`[audio:${this.guildId}] ${message}`, meta ?? {});
      return;
    }
    const line = `[audio:${this.guildId}] ${message}`;
    if (level === "error") console.error(line, meta);
    else if (level === "warn") console.warn(line, meta);
    else console.info(line, meta);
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
    const connection = shoukaku.connections.get(this.guildId);

    if (existing && (!connection || connection.channelId === channelId)) {
      this.attachPlayerListeners(existing);
      await this.syncVolume(existing);
      return existing;
    }

    const player = await shoukaku.joinVoiceChannel({
      guildId: this.guildId,
      channelId,
      shardId,
      deaf: true,
    });
    this.attachPlayerListeners(player);
    await this.syncVolume(player);
    return player;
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
    this.maybeSaveSession(queue);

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
    if (this.listeningPlayers.has(player)) return;
    this.listeningPlayers.add(player);

    player.on("end", (reason) => {
      if (reason.reason === "finished" || reason.reason === "loadFailed") {
        void this.handleTrackEnd();
      }
    });

    player.on("exception", (err) => {
      this.log("error", "track exception", err);
      void this.handleTrackEnd();
    });

    player.on("stuck", (data) => {
      this.log("warn", "track stuck", data);
      void this.handleStuck();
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
    this.rememberTitle(track.title);
    this.cancelDisconnect();
    this.requireShoukaku();

    let player = getShoukakuPlayer(this.guildId);
    if (!player) {
      if (!this.activeChannelId) {
        throw new Error("No active voice channel configured for player.");
      }
      player = await this.ensurePlayer(this.activeChannelId, 0);
    } else {
      this.attachPlayerListeners(player);
      await this.syncVolume(player);
    }

    const encoded = await this.resolveEncodedTrack(player, track);
    await player.playTrack({ track: { encoded } });

    this.trackStartedAt = Date.now();
    const queue = this.getQueueFn();
    if (announce && queue) void this.announceTrack(queue);
    this.scheduleAutoplayPrefetch(track);
    void this.saveSession(track).catch((error) =>
      this.reportSessionFailure("save", error),
    );
    return true;
  }

  /** Starts queued playback when nothing is currently live on Shoukaku. */
  async startIfIdle(): Promise<boolean> {
    const queue = this.getQueueFn();
    if (!queue?.currentTrack) return false;
    const player = getShoukakuPlayer(this.guildId);
    if (player?.track) return true;
    await this.playTrack(queue.currentTrack);
    return true;
  }

  private rememberTitle(title: string): void {
    this.recentTitles.push(title);
    if (this.recentTitles.length > 20) this.recentTitles.shift();
  }

  private guildAccessor() {
    return this.getServices()?.data?.guild(this.guildId);
  }

  private reportSessionFailure(action: string, error: unknown): void {
    this.log("error", `session ${action} failed`, { error });
  }

  private maybeSaveSession(queue: AudioQueue): void {
    if (!queue.currentTrack) return;
    if (Date.now() - this.lastSessionSaveAt < SessionSaveIntervalMs) return;
    void this.saveSession(queue.currentTrack).catch((error) =>
      this.reportSessionFailure("save", error),
    );
  }

  private async saveSession(track: AudioTrack): Promise<void> {
    const queue = this.getQueueFn();
    const accessor = this.guildAccessor();
    if (!this.activeChannelId || !queue || !accessor) return;
    const stats = queue.getStats();
    const player = getShoukakuPlayer(this.guildId);
    const positionMs =
      typeof player?.position === "number" && player.position > 0
        ? player.position
        : stats.positionMs;
    const session: PersistedAudioSession = {
      guildId: this.guildId,
      voiceChannelId: this.activeChannelId,
      textChannelId: this.textChannelId,
      track,
      queue: stats.tracks.slice(0, 25),
      volume: stats.volume,
      loopMode: stats.loopMode,
      autoplay: this.autoplayEnabled,
      positionMs,
      savedAt: Date.now(),
    };
    this.lastSessionSaveAt = Date.now();
    await accessor.withLock(SessionKey, () =>
      accessor.set(SessionKey, session, { ttlMs: SessionTtlMs }),
    );
  }

  private async clearSession(): Promise<void> {
    const accessor = this.guildAccessor();
    if (!accessor) return;
    await accessor.withLock(SessionKey, () => accessor.delete(SessionKey));
  }

  private async readPersistedVolume(): Promise<number | null> {
    const accessor = this.guildAccessor();
    if (!accessor) return null;
    try {
      const value = await accessor.get<number>(VolumeKey);
      return typeof value === "number" && Number.isFinite(value)
        ? clamp(value, 0, 100)
        : null;
    } catch (error) {
      this.log("warn", "volume read failed", { error });
      return null;
    }
  }

  private async persistVolume(volume: number): Promise<void> {
    const accessor = this.guildAccessor();
    if (!accessor) return;
    try {
      await accessor.withLock(VolumeKey, () =>
        accessor.set(VolumeKey, volume, { ttlMs: VolumeTtlMs }),
      );
    } catch (error) {
      this.log("warn", "volume persist failed", { error });
    }
  }

  private async applyVolume(player: Player, volume: number): Promise<void> {
    try {
      await player.setGlobalVolume(toLavalinkVolume(volume));
    } catch (error) {
      this.log("warn", "failed to apply volume", { error });
    }
  }

  private async syncVolume(player: Player): Promise<void> {
    if (this.syncedPlayer === player) return;
    const queue = this.getQueueFn();
    const stored = await this.readPersistedVolume();
    if (stored !== null && queue) queue.setVolume(stored);
    await this.applyVolume(player, stored ?? queue?.volume ?? 100);
    this.syncedPlayer = player;
  }

  async setVolume(volume: number): Promise<number> {
    const queue = this.getQueueFn();
    const next = queue
      ? queue.setVolume(volume)
      : Math.round(clamp(volume, 0, 100));
    const player = getShoukakuPlayer(this.guildId);
    if (player) await this.applyVolume(player, next);
    await this.persistVolume(next);
    this.lastProgressKey = "";
    return next;
  }

  async pause(): Promise<boolean> {
    const queue = this.getQueueFn();
    const player = getShoukakuPlayer(this.guildId);
    if (!player || queue?.state !== "playing") return false;
    await player.setPaused(true);
    queue.pause();
    return true;
  }

  async resume(): Promise<boolean> {
    const queue = this.getQueueFn();
    const player = getShoukakuPlayer(this.guildId);
    if (!player || queue?.state !== "paused") return false;
    await player.setPaused(false);
    queue.resume();
    this.startProgressUpdates(15_000);
    return true;
  }

  /** Pauses playback while no human listeners remain in the voice channel. */
  async pauseForEmptyChannel(): Promise<void> {
    const queue = this.getQueueFn();
    if (queue?.state !== "playing") return;
    this.autoPaused = true;
    await this.pause();
  }

  /** Resumes only playback that was paused because the channel emptied. */
  async resumeIfAutoPaused(): Promise<void> {
    if (!this.autoPaused) return;
    this.autoPaused = false;
    await this.resume();
  }

  getPosition(): number {
    const player = getShoukakuPlayer(this.guildId);
    if (player && typeof player.position === "number" && player.position > 0) {
      return player.position;
    }
    return this.getQueueFn()?.positionMs ?? 0;
  }

  async seek(positionMs: number): Promise<number> {
    const player = getShoukakuPlayer(this.guildId);
    if (!player) throw new Error("No active audio player.");
    const queue = this.getQueueFn();
    const duration = queue?.currentTrack?.durationMs ?? 0;
    const upperBound = duration > 0 ? duration : Math.max(0, positionMs);
    const target = Math.round(clamp(positionMs, 0, upperBound));
    await player.seekTo(target);
    queue?.setPosition(target);
    this.trackStartedAt = Date.now() - target;
    this.lastProgressKey = "";
    return target;
  }

  async setFilter(presetName: FilterPresetName): Promise<void> {
    const player = getShoukakuPlayer(this.guildId);
    if (player) {
      await applyPlayerFilter(player, presetName);
    }
  }

  async stop(): Promise<void> {
    this.stopProgressUpdates();
    this.cancelAutoplayPrefetch();
    const player = getShoukakuPlayer(this.guildId);
    this.getQueueFn()?.stop();
    if (player) await player.stopTrack().catch(() => undefined);
    await this.clearSession().catch((error) =>
      this.reportSessionFailure("clear", error),
    );
    this.scheduleDisconnect();
  }

  async skip(count = 1): Promise<AudioTrack | null> {
    const queue = this.getQueueFn();
    if (!queue) return null;
    const next = queue.skip(count);
    if (next) {
      await this.playGuarded(next);
      return next;
    }
    await this.stop();
    return null;
  }

  async previous(): Promise<AudioTrack | null> {
    const queue = this.getQueueFn();
    if (!queue) return null;
    const previous = queue.previous();
    if (!previous) return null;
    await this.playGuarded(previous);
    return previous;
  }

  destroy(): void {
    this.stopProgressUpdates();
    this.cancelAutoplayPrefetch();
    this.cancelDisconnect();
    void this.clearSession().catch((error) =>
      this.reportSessionFailure("clear", error),
    );
    const shoukaku = getShoukaku();
    if (shoukaku) void shoukaku.leaveVoiceChannel(this.guildId);
    this.activeChannelId = null;
    voicePlayers.delete(this.guildId);
  }

  private async tryAutoplay(queue: AudioQueue): Promise<boolean> {
    if (!this.autoplayEnabled) return false;
    try {
      const recommended = await getAutoplayTrack(this.lastTrack, [
        ...this.recentTitles,
        ...queue.tracks.map((track) => track.title),
      ]);
      if (!recommended) return false;
      queue.enqueue(recommended);
      const next = queue.currentTrack;
      if (!next) return false;
      await this.playGuarded(next);
      return true;
    } catch (err) {
      this.log("warn", "autoplay resolution error", err);
      return false;
    }
  }

  /** Advances to the next queued track or starts autoplay. */
  async handleTrackEnd(ignoreLoop = false): Promise<void> {
    await this.advance(ignoreLoop);
  }

  /** Handles a Lavalink `stuck` event by skipping the wedged track. */
  async handleStuck(): Promise<void> {
    if (this.stuckInFlight) return;
    this.stuckInFlight = true;
    try {
      this.log("warn", "skipping stuck track");
      await this.advance(true);
    } finally {
      this.stuckInFlight = false;
    }
  }

  private async advance(ignoreLoop: boolean): Promise<void> {
    const queue = this.getQueueFn();
    if (!queue) return;

    const next = queue.next(ignoreLoop);
    if (next) {
      await this.playGuarded(next);
      return;
    }

    if (await this.tryAutoplay(queue)) return;
    this.scheduleDisconnect();
  }

  private async playGuarded(track: AudioTrack): Promise<void> {
    try {
      await this.playTrack(track);
    } catch (error) {
      await this.recoverPlayback(error);
    }
  }

  /**
   * Re-arms playback after a node failover by moving the player and retrying
   * the current track exactly once before giving up.
   */
  private async recoverPlayback(error: unknown): Promise<void> {
    this.log("warn", "playback failed", { error });
    const player = getShoukakuPlayer(this.guildId);
    const track = this.getQueueFn()?.currentTrack;
    if (player && track && isLavalinkAvailable()) {
      const moved = await player.move().catch(() => false);
      if (moved) {
        try {
          await this.playTrack(track);
          return;
        } catch (retryError) {
          this.log("error", "playback retry after failover failed", {
            error: retryError,
          });
        }
      }
    }
    this.scheduleDisconnect();
  }

  private scheduleAutoplayPrefetch(track: AudioTrack | null): void {
    this.cancelAutoplayPrefetch();
    if (!this.autoplayEnabled || !track || track.durationMs < 30_000) return;
    const delay = Math.max(5_000, track.durationMs - AutoplayPrefetchLeadMs);
    this.autoplayPrefetchTimer = setTimeout(() => {
      this.autoplayPrefetchTimer = null;
      void prefetchAutoplayPool(track).catch((error) => {
        this.log("warn", "autoplay prefetch failed", { error });
      });
    }, delay);
    this.autoplayPrefetchTimer.unref();
  }

  private cancelAutoplayPrefetch(): void {
    if (this.autoplayPrefetchTimer) {
      clearTimeout(this.autoplayPrefetchTimer);
      this.autoplayPrefetchTimer = null;
    }
  }

  private scheduleDisconnect(delayMs = this.autoDisconnectDelayMs): void {
    this.cancelDisconnect();
    this.disconnectTimer = setTimeout(() => {
      this.disconnectTimer = null;
      if (!this.getQueueFn()?.currentTrack) {
        this.destroy();
      }
    }, delayMs);
    this.disconnectTimer.unref();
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
  services: ModuleServices,
  getQueue: (guildId: string) => AudioQueue | undefined,
  getPlayer: (guildId: string) => GuildVoicePlayer,
  getAutoDisconnectDelaySec?: (guildId: string) => Promise<number>,
): Promise<void> {
  const data = services.data;
  if (!data) return;

  const moduleName = services.moduleName ?? AudioModuleName;
  const now = Date.now();
  let after: string | undefined;

  for (;;) {
    const page = await services.db.moduleData.list<PersistedAudioSession>({
      scope: "guild",
      moduleName,
      key: SessionKey,
      limit: 500,
      ...(after !== undefined ? { after: { id: after } } : {}),
    });

    for (const row of page.rows) {
      const guildId = row.guildId;
      if (guildId === null) continue;
      const session = row.value;
      const accessor = data.guild(guildId);

      if (now - session.savedAt > SessionTtlMs) {
        await accessor.withLock(SessionKey, () => accessor.delete(SessionKey));
        continue;
      }

      // A live track means this node already resumed playback (failover path).
      if (getShoukakuPlayer(guildId)?.track) continue;

      const guild = services.client.guilds.cache.get(guildId);
      const channel = guild?.channels.cache.get(session.voiceChannelId);
      if (!channel?.isVoiceBased()) continue;

      const hasListeners = channel.members.some((m) => !m.user.bot);
      if (!hasListeners) continue;

      try {
        const queue = getQueue(guildId);
        if (!queue) continue;
        queue.setLoopMode(session.loopMode);
        queue.restore(session.track, session.queue);

        const voicePlayer = getPlayer(guildId);
        voicePlayer.setServicesGetter(() => services);
        voicePlayer.setAutoplay(session.autoplay);
        if (getAutoDisconnectDelaySec) {
          const delaySec = await getAutoDisconnectDelaySec(guildId).catch(
            () => null,
          );
          if (delaySec !== null) {
            voicePlayer.setAutoDisconnectDelay(delaySec * 1000);
          }
        }
        if (session.textChannelId) {
          voicePlayer.setTextChannelId(session.textChannelId);
        }

        await voicePlayer.connect(channel);
        await voicePlayer.setVolume(session.volume);
        await voicePlayer.playTrack(session.track, true);
        if (Number.isFinite(session.positionMs) && session.positionMs > 0) {
          await voicePlayer.seek(session.positionMs);
        }
      } catch (error) {
        reportRestoreFailure(services, guildId, error);
      }
    }

    if (!page.hasMore) break;
    after = page.rows.at(-1)?.id;
    if (after === undefined) break;
  }
}

function reportRestoreFailure(
  services: ModuleServices,
  guildId: string,
  error: unknown,
): void {
  services.observability.logger.error(
    `[audio:${guildId}] session restore failed`,
    { error },
  );
}
