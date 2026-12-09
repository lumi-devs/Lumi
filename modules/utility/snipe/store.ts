export const SnipeMaxChannels = 500;
export const SnipeMaxPerChannel = 10;
export const SnipeTtlMs = 15 * 60_000;

const MaxStoredContent = 2_000;

export type SnipeKind = "delete" | "edit";

export interface SnipeAuthor {
  readonly id: string;
  readonly bot: boolean;
}

export interface SnipeAttachment {
  readonly name: string;
  readonly url: string;
  readonly contentType: string | null;
}

export interface SnipeEntry {
  readonly messageId: string;
  readonly guildId: string;
  readonly channelId: string;
  readonly kind: SnipeKind;
  readonly author: SnipeAuthor | null;
  readonly content: string;
  readonly afterContent: string | null;
  readonly attachments: readonly SnipeAttachment[];
  readonly createdAt: number;
  readonly recordedAt: number;
}

export interface SnipeEntryInput {
  readonly messageId: string;
  readonly guildId: string;
  readonly channelId: string;
  readonly author: SnipeAuthor | null;
  readonly content: string;
  readonly afterContent?: string | null;
  readonly attachments?: readonly SnipeAttachment[];
  readonly createdAt: number;
}

export interface SnipeLookupQuery {
  readonly index: number;
  readonly maxAgeMs: number;
  readonly maxEntries: number;
  readonly now?: number;
}

export interface SnipeLookup {
  readonly entry: SnipeEntry | null;
  readonly total: number;
}

export interface SnipeStoreOptions {
  readonly channelLimit?: number;
  readonly perChannelLimit?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

interface ChannelBuffer {
  deletes: SnipeEntry[];
  edits: SnipeEntry[];
}

const clampLimit = (value: number, max: number): number =>
  Math.min(Math.max(1, Math.trunc(value)), max);

const clipStored = (value: string): string =>
  value.length > MaxStoredContent ? value.slice(0, MaxStoredContent) : value;

const channelKey = (guildId: string, channelId: string): string =>
  `${guildId}:${channelId}`;

const bufferFor = (kind: SnipeKind): keyof ChannelBuffer =>
  kind === "delete" ? "deletes" : "edits";

export class SnipeStore {
  private readonly channels = new Map<string, ChannelBuffer>();
  private readonly channelLimit: number;
  private readonly perChannelLimit: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: SnipeStoreOptions = {}) {
    this.channelLimit = clampLimit(
      options.channelLimit ?? SnipeMaxChannels,
      SnipeMaxChannels,
    );
    this.perChannelLimit = clampLimit(
      options.perChannelLimit ?? SnipeMaxPerChannel,
      SnipeMaxPerChannel,
    );
    this.ttlMs = Math.min(options.ttlMs ?? SnipeTtlMs, SnipeTtlMs);
    this.now = options.now ?? Date.now;
  }

  recordDelete(input: SnipeEntryInput, perChannelLimit?: number): void {
    this.record("delete", input, perChannelLimit);
  }

  recordEdit(input: SnipeEntryInput, perChannelLimit?: number): void {
    this.record("edit", input, perChannelLimit);
  }

  get(
    guildId: string,
    channelId: string,
    kind: SnipeKind,
    query: SnipeLookupQuery,
  ): SnipeLookup {
    const key = channelKey(guildId, channelId);
    const buffer = this.channels.get(key);
    if (!buffer) return { entry: null, total: 0 };

    const now = query.now ?? this.now();
    const maxAgeMs = Math.max(0, query.maxAgeMs);
    const live = buffer[bufferFor(kind)].filter(
      (entry) =>
        now - entry.recordedAt <= this.ttlMs &&
        now - entry.recordedAt <= maxAgeMs,
    );
    buffer[bufferFor(kind)] = live;

    if (buffer.deletes.length === 0 && buffer.edits.length === 0) {
      this.channels.delete(key);
      return { entry: null, total: 0 };
    }

    const visible = live.slice(-Math.max(1, Math.trunc(query.maxEntries)));
    this.touch(key, buffer);
    return {
      entry: visible[visible.length - query.index] ?? null,
      total: visible.length,
    };
  }

  size(): number {
    return this.channels.size;
  }

  clear(): void {
    this.channels.clear();
  }

  private record(
    kind: SnipeKind,
    input: SnipeEntryInput,
    perChannelLimit: number | undefined,
  ): void {
    const now = this.now();
    const key = channelKey(input.guildId, input.channelId);
    const buffer = this.channels.get(key) ?? { deletes: [], edits: [] };
    const segment = bufferFor(kind);
    const live = buffer[segment].filter(
      (entry) => now - entry.recordedAt <= this.ttlMs,
    );
    const deduped = live.filter(
      (entry) => entry.messageId !== input.messageId,
    );

    deduped.push({
      messageId: input.messageId,
      guildId: input.guildId,
      channelId: input.channelId,
      kind,
      author: input.author,
      content: clipStored(input.content),
      afterContent:
        input.afterContent === undefined || input.afterContent === null
          ? null
          : clipStored(input.afterContent),
      attachments: input.attachments ?? [],
      createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now,
      recordedAt: now,
    });

    const limit = clampLimit(
      perChannelLimit ?? this.perChannelLimit,
      this.perChannelLimit,
    );
    buffer[segment] = deduped.slice(-limit);
    this.channels.set(key, buffer);
    this.enforceChannelLimit();
  }

  private touch(key: string, buffer: ChannelBuffer): void {
    this.channels.delete(key);
    this.channels.set(key, buffer);
  }

  private enforceChannelLimit(): void {
    while (this.channels.size > this.channelLimit) {
      const oldestKey = this.channels.keys().next().value;
      if (oldestKey === undefined) return;
      this.channels.delete(oldestKey);
    }
  }
}

export const snipeStore = new SnipeStore();
