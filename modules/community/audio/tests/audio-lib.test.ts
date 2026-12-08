import { describe, expect, it } from "vitest";
import {
  calculateTitleSimilarity,
  normalizeTitle,
  scaleLogarithmicVolume,
} from "../lib/dsp.js";
import { formatDuration, renderProgressBar } from "../lib/format.js";
import { AudioManager } from "../lib/manager.js";
import { AudioQueue } from "../lib/queue.js";
import type { AudioTrack } from "../lib/types.js";

function fakeTrack(id: string, durationMs = 180_000): AudioTrack {
  return {
    id,
    title: `Track ${id}`,
    author: "Test Artist",
    durationMs,
    uri: `https://example.com/${id}`,
    requesterId: "123456789012345678",
    requesterTag: "Tester#0001",
  };
}

describe("audio formatters", () => {
  it("formats duration correctly for seconds, minutes, and hours", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(45_000)).toBe("00:45");
    expect(formatDuration(65_000)).toBe("01:05");
    expect(formatDuration(3_661_000)).toBe("01:01:01");
    expect(formatDuration(-10)).toBe("00:00");
    expect(formatDuration(Number.NaN)).toBe("00:00");
  });

  it("renders progress bar with current and total timestamps", () => {
    const bar = renderProgressBar(60_000, 180_000, 10);
    expect(bar).toContain("🔘");
    expect(bar).toContain("[01:00 / 03:00]");

    const liveBar = renderProgressBar(0, 0, 10);
    expect(liveBar).toContain("[LIVE]");
  });
});

describe("AudioQueue", () => {
  it("initializes with idle state and default volume", () => {
    const queue = new AudioQueue("guild-1");
    expect(queue.state).toBe("idle");
    expect(queue.volume).toBe(100);
    expect(queue.loopMode).toBe("off");
    expect(queue.currentTrack).toBe(null);
  });

  it("auto-plays first enqueued track if idle", () => {
    const queue = new AudioQueue("guild-1");
    const t1 = fakeTrack("1");
    const t2 = fakeTrack("2");

    queue.enqueue([t1, t2]);
    expect(queue.state).toBe("playing");
    expect(queue.currentTrack).toEqual(t1);
    expect(queue.tracks.length).toBe(1);
    expect(queue.tracks[0]).toEqual(t2);
  });

  it("handles loopMode track correctly", () => {
    const queue = new AudioQueue("guild-1");
    const t1 = fakeTrack("1");
    const t2 = fakeTrack("2");
    queue.enqueue([t1, t2]);
    queue.setLoopMode("track");

    const next = queue.next();
    expect(next).toEqual(t1);
    expect(queue.currentTrack).toEqual(t1);
    expect(queue.tracks.length).toBe(1);
  });

  it("handles loopMode queue correctly", () => {
    const queue = new AudioQueue("guild-1");
    const t1 = fakeTrack("1");
    const t2 = fakeTrack("2");
    queue.enqueue([t1, t2]);
    queue.setLoopMode("queue");

    const next = queue.next();
    expect(next).toEqual(t2);
    expect(queue.currentTrack).toEqual(t2);
    // t1 was pushed to the end of the queue
    expect(queue.tracks.length).toBe(1);
    expect(queue.tracks[0]).toEqual(t1);
  });

  it("supports track history and previous() navigation", () => {
    const queue = new AudioQueue("guild-1");
    const t1 = fakeTrack("1");
    const t2 = fakeTrack("2");
    queue.enqueue([t1, t2]);

    queue.next(); // Advances to t2, pushes t1 to history
    expect(queue.currentTrack).toEqual(t2);

    const prev = queue.previous();
    expect(prev).toEqual(t1);
    expect(queue.currentTrack).toEqual(t1);
    expect(queue.tracks[0]).toEqual(t2);
  });

  it("clamps volume between 0 and 100", () => {
    const queue = new AudioQueue("guild-1");
    expect(queue.setVolume(150)).toBe(100);
    expect(queue.setVolume(-20)).toBe(0);
    expect(queue.setVolume(45)).toBe(45);
  });

  it("pauses, resumes, skips, and stops cleanly", () => {
    const queue = new AudioQueue("guild-1");
    queue.enqueue([fakeTrack("1"), fakeTrack("2"), fakeTrack("3")]);

    expect(queue.pause()).toBe(true);
    expect(queue.state).toBe("paused");
    expect(queue.resume()).toBe(true);
    expect(queue.state).toBe("playing");

    queue.skip(1);
    expect(queue.currentTrack?.id).toBe("2");

    queue.stop();
    expect(queue.state).toBe("idle");
    expect(queue.currentTrack).toBe(null);
    expect(queue.tracks.length).toBe(0);
  });

  it("provides comprehensive stats snapshot", () => {
    const queue = new AudioQueue("guild-1", { defaultVolume: 80 });
    queue.enqueue([fakeTrack("1", 60_000), fakeTrack("2", 120_000)]);
    queue.setPosition(15_000);

    const stats = queue.getStats();
    expect(stats.guildId).toBe("guild-1");
    expect(stats.state).toBe("playing");
    expect(stats.positionMs).toBe(15_000);
    expect(stats.volume).toBe(80);
    expect(stats.queueLength).toBe(1);
    expect(stats.totalDurationMs).toBe(180_000);
  });

  it("supports skipto, move, and multi-remove queue operations", () => {
    const queue = new AudioQueue("guild-1");
    queue.enqueue([
      fakeTrack("A", 10_000),
      fakeTrack("B", 20_000),
      fakeTrack("C", 30_000),
      fakeTrack("D", 40_000),
      fakeTrack("E", 50_000),
    ]);
    // current is A, queue is [B, C, D, E]
    expect(queue.currentTrack?.id).toBe("A");
    expect(queue.tracks.map((t) => t.id)).toEqual(["B", "C", "D", "E"]);

    // Move D (index 2) to front of queue (index 0)
    expect(queue.move(2, 0)).toBe(true);
    expect(queue.tracks.map((t) => t.id)).toEqual(["D", "B", "C", "E"]);

    // Remove multiple indices (0 and 2: D and C)
    const removed = queue.remove([0, 2]);
    expect(removed.map((t) => t.id)).toEqual(["D", "C"]);
    expect(queue.tracks.map((t) => t.id)).toEqual(["B", "E"]);

    // skipto position 2 (E)
    const jumped = queue.skipto(2);
    expect(jumped?.id).toBe("E");
    expect(queue.currentTrack?.id).toBe("E");
    expect(queue.tracks.length).toBe(0);
  });
});

describe("AudioManager", () => {
  it("creates and retrieves per-guild queues", () => {
    const manager = new AudioManager();
    const q1 = manager.getOrCreateQueue("guild-1");
    expect(manager.getQueue("guild-1")).toBe(q1);
    expect(manager.hasQueue("guild-1")).toBe(true);
    expect(manager.hasQueue("guild-2")).toBe(false);

    expect(manager.deleteQueue("guild-1")).toBe(true);
    expect(manager.hasQueue("guild-1")).toBe(false);
  });

  it("aggregates stats across all active guild queues", () => {
    const manager = new AudioManager();
    manager.getOrCreateQueue("g1");
    manager.getOrCreateQueue("g2");

    const allStats = manager.getAllStats();
    expect(Object.keys(allStats)).toEqual(["g1", "g2"]);
  });
});

describe("Audio DSP Native Engine", () => {
  it("normalizes song titles removing metadata brackets in C", () => {
    expect(normalizeTitle("Sailor Song (Official Music Video) [Remix]")).toBe(
      "sailorsong",
    );
    expect(normalizeTitle("Husn (Acoustic Version) {Live at Delhi}")).toBe(
      "husn",
    );
    expect(normalizeTitle("Blinding Lights")).toBe("blindinglights");
    expect(normalizeTitle("")).toBe("");
  });

  it("calculates title similarity accurately in C", () => {
    expect(calculateTitleSimilarity("sailorsong", "sailorsong")).toBe(1.0);
    expect(
      calculateTitleSimilarity("sailorsong", "sailorsongremix"),
    ).toBeGreaterThanOrEqual(0.85);
    expect(calculateTitleSimilarity("husn", "maula")).toBeLessThan(0.4);
    expect(calculateTitleSimilarity("", "test")).toBe(0.0);
  });

  it("scales volume logarithmically for natural loudness curve", () => {
    expect(scaleLogarithmicVolume(0)).toBe(0);
    expect(scaleLogarithmicVolume(100)).toBe(100);
    expect(scaleLogarithmicVolume(50)).toBeLessThan(50); // Logarithmic curve is concave
    expect(scaleLogarithmicVolume(75)).toBeGreaterThan(
      scaleLogarithmicVolume(50),
    );
  });
});
