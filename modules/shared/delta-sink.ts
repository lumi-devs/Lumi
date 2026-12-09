export interface DeltaSinkLogger {
  warn(message: string, meta?: unknown): void;
}

export interface DeltaSinkOptions<Entry> {
  label: string;
  keyOf(entry: Entry): string;
  merge(current: Entry, next: Entry): Entry;
  apply(entries: readonly Entry[]): Promise<void>;
  logger: DeltaSinkLogger;
  intervalMs?: number;
  batchSize?: number;
  maxPending?: number;
}

export interface DeltaSink<Entry> {
  add(entry: Entry): void;
  flush(): Promise<void>;
  pending(): number;
  discard(predicate: (entry: Entry) => boolean): number;
  stop(): Promise<void>;
}

const DefaultIntervalMs = 5_000;
const DefaultBatchSize = 500;
const DefaultMaxPending = 10_000;
const StopFlushAttempts = 3;

export function createDeltaSink<Entry>(
  options: DeltaSinkOptions<Entry>,
): DeltaSink<Entry> {
  const intervalMs = options.intervalMs ?? DefaultIntervalMs;
  const batchSize = Math.max(
    1,
    Math.floor(options.batchSize ?? DefaultBatchSize),
  );
  const maxPending = Math.max(
    1,
    Math.floor(options.maxPending ?? DefaultMaxPending),
  );

  let buffer = new Map<string, Entry>();
  let flushing: Promise<void> | null = null;
  let stopped = false;

  const reportFlushError = (error: unknown): void => {
    options.logger.warn(`[${options.label}] delta flush crashed`, { error });
  };

  function mergeInto(target: Map<string, Entry>, entry: Entry): void {
    const key = options.keyOf(entry);
    const existing = target.get(key);
    target.set(
      key,
      existing === undefined ? entry : options.merge(existing, entry),
    );
  }

  function trim(): number {
    let dropped = 0;
    while (buffer.size > maxPending) {
      const oldest = buffer.keys().next().value;
      if (oldest === undefined) break;
      buffer.delete(oldest);
      dropped++;
    }
    return dropped;
  }

  async function runFlush(): Promise<void> {
    if (buffer.size === 0) return;
    const snapshot = buffer;
    buffer = new Map();
    const entries = [...snapshot.values()];

    for (let offset = 0; offset < entries.length; offset += batchSize) {
      const chunk = entries.slice(offset, offset + batchSize);
      try {
        await options.apply(chunk);
      } catch (error) {
        const failed = entries.slice(offset);
        for (const entry of failed) mergeInto(buffer, entry);
        options.logger.warn(`[${options.label}] delta flush failed`, {
          error,
          failed: failed.length,
          pending: buffer.size,
        });
        return;
      }
    }
  }

  function flush(): Promise<void> {
    if (flushing) return flushing;
    if (buffer.size === 0) return Promise.resolve();
    flushing = runFlush().finally(() => {
      flushing = null;
    });
    return flushing;
  }

  function add(entry: Entry): void {
    if (stopped) return;
    mergeInto(buffer, entry);
    const dropped = trim();
    if (dropped > 0) {
      options.logger.warn(`[${options.label}] delta buffer overflow`, {
        dropped,
        pending: buffer.size,
      });
    }
    if (buffer.size >= maxPending) void flush().catch(reportFlushError);
  }

  function discard(predicate: (entry: Entry) => boolean): number {
    let removed = 0;
    for (const [key, entry] of buffer) {
      if (!predicate(entry)) continue;
      buffer.delete(key);
      removed++;
    }
    return removed;
  }

  const timer: ReturnType<typeof setInterval> | null =
    intervalMs > 0
      ? setInterval(() => {
          void flush().catch(reportFlushError);
        }, intervalMs)
      : null;
  if (timer && "unref" in timer) timer.unref();

  async function stop(): Promise<void> {
    if (timer) clearInterval(timer);
    for (
      let attempt = 0;
      attempt < StopFlushAttempts && (flushing !== null || buffer.size > 0);
      attempt++
    ) {
      await flush();
    }
    stopped = true;
  }

  return {
    add,
    flush,
    pending: () => buffer.size,
    discard,
    stop,
  };
}
