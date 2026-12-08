import { describe, expect, it } from "vitest";
import {
  applyBatchCounters,
  type BulkJobCounters,
  type BulkJobProgress,
  cancelJobStatus,
  classifyJobStatus,
  isRunnableJob,
  isTerminalJob,
  MaxBulkRoleBatchAttempts,
  nextTargetBatch,
  progressBar,
  progressPercent,
  readTargets,
  resumeJobStatus,
} from "../worker-logic.js";

const job: BulkJobProgress = {
  status: "running",
  total: 10,
  processed: 4,
  failed: 1,
};

const counters: BulkJobCounters = {
  total: 200,
  targetCursor: 190,
  processed: 190,
  failed: 0,
  attempts: 0,
};

describe("bulk role job resume logic", () => {
  it("resumes only paused jobs", () => {
    expect(resumeJobStatus("paused")).toBe("pending");
    expect(resumeJobStatus("running")).toBe("running");
    expect(resumeJobStatus("cancelled")).toBe("cancelled");
  });

  it("cancels any non-terminal job", () => {
    expect(cancelJobStatus("pending")).toBe("cancelled");
    expect(cancelJobStatus("running")).toBe("cancelled");
    expect(cancelJobStatus("paused")).toBe("cancelled");
    expect(cancelJobStatus("completed")).toBe("completed");
    expect(cancelJobStatus("failed")).toBe("failed");
  });

  it("runs pending and running jobs only", () => {
    expect(isRunnableJob("pending")).toBe(true);
    expect(isRunnableJob("running")).toBe(true);
    expect(isRunnableJob("paused")).toBe(false);
    expect(isRunnableJob("cancelled")).toBe(false);
    expect(isTerminalJob("completed")).toBe(true);
  });
});

describe("bulk role frozen target set", () => {
  it("only accepts string target ids", () => {
    expect(readTargets(["a", 1, "b", null])).toEqual(["a", "b"]);
    expect(readTargets({})).toEqual([]);
  });

  it("pages the frozen targets by cursor without re-reading the guild", () => {
    expect(nextTargetBatch(["a", "b", "c", "d"], 0, 2)).toEqual(["a", "b"]);
    expect(nextTargetBatch(["a", "b", "c", "d"], 2, 2)).toEqual(["c", "d"]);
    expect(nextTargetBatch(["a", "b", "c", "d"], 4, 2)).toEqual([]);
  });

  it("counts each target once", () => {
    const next = applyBatchCounters(
      { ...counters, total: 4, targetCursor: 0, processed: 0 },
      { attempted: 2, succeeded: 2, failed: 0 },
    );
    expect(next).toEqual({
      total: 4,
      targetCursor: 2,
      processed: 2,
      failed: 0,
      attempts: 0,
    });
    const afterSecond = applyBatchCounters(next, {
      attempted: 2,
      succeeded: 1,
      failed: 1,
    });
    expect(afterSecond.targetCursor).toBe(4);
    expect(afterSecond.processed).toBe(4);
    expect(afterSecond.failed).toBe(1);
  });

  it("does not classify a mostly-successful job as failed", () => {
    const done = applyBatchCounters(counters, {
      attempted: 10,
      succeeded: 9,
      failed: 1,
    });
    expect(done).toMatchObject({ targetCursor: 200, processed: 200, failed: 1 });
    expect(classifyJobStatus(done)).toBe("completed");
  });

  it("never exceeds total when counters are capped", () => {
    const capped = applyBatchCounters(
      { ...counters, total: 3, targetCursor: 3, processed: 3, failed: 1 },
      { attempted: 5, succeeded: 5, failed: 5 },
    );
    expect(capped.targetCursor).toBe(3);
    expect(capped.processed).toBe(3);
    expect(capped.failed).toBe(3);
  });

  it("gives up after a capped number of fruitless batches", () => {
    let state = applyBatchCounters(
      { ...counters, targetCursor: 0, processed: 0, failed: 0 },
      { attempted: 10, succeeded: 0, failed: 10 },
    );
    expect(classifyJobStatus(state)).toBe("pending");
    for (let index = 1; index < MaxBulkRoleBatchAttempts; index += 1) {
      state = applyBatchCounters(state, {
        attempted: 0,
        succeeded: 0,
        failed: 10,
      });
    }
    expect(state.attempts).toBe(MaxBulkRoleBatchAttempts);
    expect(classifyJobStatus(state)).toBe("failed");
  });

  it("resets the attempt counter after any success", () => {
    const failing = applyBatchCounters(
      { ...counters, targetCursor: 0, processed: 0, failed: 0, attempts: 3 },
      { attempted: 1, succeeded: 0, failed: 1 },
    );
    expect(failing.attempts).toBe(4);
    const recovered = applyBatchCounters(failing, {
      attempted: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(recovered.attempts).toBe(0);
  });
});

describe("bulk role progress rendering", () => {
  it("renders progress percentages and bars", () => {
    expect(progressPercent(job)).toBe(40);
    expect(progressBar(job, 10)).toBe("████░░░░░░");
    expect(progressPercent({ ...job, total: 0 })).toBe(100);
  });
});
