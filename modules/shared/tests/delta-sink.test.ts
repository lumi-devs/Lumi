import { describe, expect, it, vi } from "vitest";
import { createDeltaSink } from "../delta-sink.js";

interface Entry {
  key: string;
  amount: number;
}

const logger = { warn: vi.fn() };

function sink(apply: (entries: readonly Entry[]) => Promise<void>, batchSize = 500) {
  return createDeltaSink<Entry>({
    label: "test",
    keyOf: (entry) => entry.key,
    merge: (current, next) => ({ ...current, amount: current.amount + next.amount }),
    apply,
    logger,
    intervalMs: 0,
    batchSize,
  });
}

describe("delta sink", () => {
  it("merges deltas by key and flushes them once", async () => {
    const apply = vi.fn(async () => undefined);
    const subject = sink(apply);

    subject.add({ key: "a", amount: 1 });
    subject.add({ key: "a", amount: 2 });
    subject.add({ key: "b", amount: 5 });
    expect(subject.pending()).toBe(2);

    await subject.flush();

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith([
      { key: "a", amount: 3 },
      { key: "b", amount: 5 },
    ]);
    expect(subject.pending()).toBe(0);
  });

  it("keeps failed deltas buffered without double counting", async () => {
    const apply = vi
      .fn<(entries: readonly Entry[]) => Promise<void>>()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue(undefined);
    const subject = sink(apply);

    subject.add({ key: "a", amount: 4 });
    await subject.flush();

    expect(subject.pending()).toBe(1);
    expect(logger.warn).toHaveBeenCalled();

    await subject.flush();

    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1]?.[0]).toEqual([{ key: "a", amount: 4 }]);
    expect(subject.pending()).toBe(0);
  });

  it("applies in bounded chunks", async () => {
    const apply = vi.fn<(entries: readonly Entry[]) => Promise<void>>(
      async () => undefined,
    );
    const subject = sink(apply, 2);

    for (const key of ["a", "b", "c", "d", "e"]) {
      subject.add({ key, amount: 1 });
    }
    await subject.flush();

    expect(apply).toHaveBeenCalledTimes(3);
    expect(apply.mock.calls.map((call) => call[0].length)).toEqual([2, 2, 1]);
  });

  it("drops buffered deltas for a user", () => {
    const apply = vi.fn(async () => undefined);
    const subject = sink(apply);

    subject.add({ key: "guild:user-1", amount: 1 });
    subject.add({ key: "guild:user-2", amount: 1 });

    expect(subject.discard((entry) => entry.key.endsWith("user-1"))).toBe(1);
    expect(subject.pending()).toBe(1);
  });

  it("flushes everything once on stop", async () => {
    const apply = vi.fn(async () => undefined);
    const subject = sink(apply);

    subject.add({ key: "a", amount: 2 });
    await subject.stop();

    expect(apply).toHaveBeenCalledTimes(1);
    expect(subject.pending()).toBe(0);
  });
});
