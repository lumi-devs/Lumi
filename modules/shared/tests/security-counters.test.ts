import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  claimTrigger,
  incrementWindow,
  securityCounterStoreHealthy,
} from "../security.js";

function distributedServices() {
  return createMockModuleServices({
    moduleName: "security",
    db: { cache: { distributed: true } as never },
  });
}

describe("security counter store", () => {
  it("counts windows in the shared cache store", async () => {
    const services = distributedServices();

    await expect(incrementWindow(services, "window", 60)).resolves.toBe(1);
    await expect(incrementWindow(services, "window", 60, 2)).resolves.toBe(3);
    await expect(services.db.cache.getString("window")).resolves.toBe("3");
    expect(securityCounterStoreHealthy(services)).toBe(true);
  });

  it("claims a trigger latch once per window", async () => {
    const services = distributedServices();

    await expect(claimTrigger(services, "latch", 60)).resolves.toBe(true);
    await expect(claimTrigger(services, "latch", 60)).resolves.toBe(false);
  });

  it("propagates counter failures and records the store as unhealthy", async () => {
    const error = vi.fn();
    const services = createMockModuleServices({
      moduleName: "security",
      db: { cache: { distributed: true } as never },
      observability: { logger: { error } },
    });
    services.db.cache.incrBy = async () => {
      throw new Error("redis down");
    };

    await expect(incrementWindow(services, "window", 60)).rejects.toThrow(
      "redis down",
    );
    expect(securityCounterStoreHealthy(services)).toBe(false);
    expect(error).toHaveBeenCalledWith("security counter store unavailable", {
      key: "window",
      error: "redis down",
    });
  });

  it("propagates trigger latch failures instead of latching in-process", async () => {
    const services = distributedServices();
    services.db.cache.setNx = async () => {
      throw new Error("redis down");
    };

    await expect(claimTrigger(services, "latch", 60)).rejects.toThrow(
      "redis down",
    );
    expect(securityCounterStoreHealthy(services)).toBe(false);
  });
});
