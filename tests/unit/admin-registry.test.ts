import { ButtonBuilder } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { AdminRegistry } from "../../src/admin/panel/registry.js";

describe("AdminRegistry", () => {
  it("returns buttons for registered modules and empty for unknown", () => {
    const registry = new AdminRegistry();
    const btn = new ButtonBuilder().setCustomId("custom:1").setLabel("Test");

    registry.register({
      moduleName: "my-module",
      getButtons: () => [btn],
    });

    expect(registry.getButtons("my-module", 0)).toEqual([btn]);
    expect(registry.getButtons("unknown-module", 0)).toEqual([]);
  });

  it("dispatches actions to matching contribution", async () => {
    const registry = new AdminRegistry();
    const handleAction = vi.fn().mockResolvedValue(true);

    registry.register({
      moduleName: "test-module",
      handleAction,
    });

    const mockInteraction = {} as any;
    const mockServices = {} as any;
    const params = {
      guildId: "123",
      action: "test_action",
      target: "foo",
      extra: "",
      extra2: "",
    };

    const handled = await registry.handleAction(
      mockInteraction,
      mockServices,
      params,
    );

    expect(handled).toBe(true);
    expect(handleAction).toHaveBeenCalledWith(
      mockInteraction,
      mockServices,
      params,
    );
  });

  it("dispatches modals to matching contribution", async () => {
    const registry = new AdminRegistry();
    const handleModal = vi.fn().mockResolvedValue(true);

    registry.register({
      moduleName: "test-module",
      handleModal,
    });

    const mockInteraction = {} as any;
    const mockServices = {} as any;
    const parts = ["lumi", "testmodal", "abc"];

    const handled = await registry.handleModal(
      mockInteraction,
      mockServices,
      "123",
      parts,
    );

    expect(handled).toBe(true);
    expect(handleModal).toHaveBeenCalledWith(
      mockInteraction,
      mockServices,
      "123",
      parts,
    );
  });
});
