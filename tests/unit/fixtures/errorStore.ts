import { vi } from "vitest";
import type { ErrorStore } from "../../../src/core/errorStore.js";

const At = "2026-01-01T00:00:00.000Z";

export function createTestErrorStore(): ErrorStore {
  return {
    record: vi.fn(async () => ({
      id: "trace",
      at: At,
      firstSeen: At,
      lastSeen: At,
      count: 1,
      source: "command",
      message: "",
    })),
    recent: vi.fn(async () => []),
    get: vi.fn(async () => null),
  };
}
