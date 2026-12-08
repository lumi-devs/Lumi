import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it, vi } from "vitest";
import {
  EconomyCapability,
  type EconomyCapabilityApi,
  provideEconomyCapability,
} from "../capability.js";

function setup() {
  const debit = vi.fn(async () => true);
  const credit = vi.fn(async () => undefined);
  const refund = vi.fn(async () => undefined);
  const provided = new Map<string, unknown>();
  const services = createMockModuleServices({
    db: {
      economy: { debit, credit, refund } as never,
    },
    capabilities: {
      provide(name, api) {
        provided.set(name, api);
        return () => provided.delete(name);
      },
      get<T>(name: string): T | undefined {
        return provided.get(name) as T | undefined;
      },
      has(name) {
        return provided.has(name);
      },
    },
  });

  const dispose = provideEconomyCapability(services);
  return { debit, credit, refund, provided, dispose };
}

describe("economy capability", () => {
  it("forwards ledger operations with the caller's arguments", async () => {
    const { debit, credit, refund, provided, dispose } = setup();
    const api = provided.get(EconomyCapability) as EconomyCapabilityApi;

    await expect(
      api.debit("guild", "user", 25n, { ledger: { type: "bet" } }),
    ).resolves.toBe(true);
    await api.credit("guild", "user", 50n, {
      ledger: { type: "win", description: "blackjack" },
    });
    await api.refund("guild", "user", 25n, { type: "refund" });

    expect(debit).toHaveBeenCalledWith("guild", "user", 25n, {
      ledger: { type: "bet" },
    });
    expect(credit).toHaveBeenCalledWith("guild", "user", 50n, {
      ledger: { type: "win", description: "blackjack" },
    });
    expect(refund).toHaveBeenCalledWith("guild", "user", 25n, {
      type: "refund",
    });

    dispose?.();
    expect(provided.has(EconomyCapability)).toBe(false);
  });

  it("does nothing when the host has no capability registry", () => {
    const services = createMockModuleServices({ capabilities: undefined });
    services.capabilities = undefined;
    expect(provideEconomyCapability(services)).toBeNull();
  });
});
