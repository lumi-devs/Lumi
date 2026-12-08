import { describe, expect, it } from "vitest";
import {
  TempVcConfigSchema,
  type TempVcGenerator,
} from "../../modules/utility/tempvc/panel.ts";
import {
  type ControlPanelState,
  controlPanelCard,
} from "../../modules/utility/tempvc/ui.ts";
import {
  adminPanelCard,
  configPanelCard,
} from "../../modules/utility/tempvc/ui-admin.ts";

const containerOf = (card: any) =>
  JSON.parse(JSON.stringify(card.components[0]));

const state: ControlPanelState = {
  channelId: "chan-1",
  channelName: "Lounge",
  ownerId: "owner-1",
  userLimit: 10,
  bitrate: 64000,
  memberCount: 3,
  locked: false,
  hidden: false,
  ownerPresent: true,
};

const actionRows = (container: any) =>
  container.components.filter((component: any) => component.type === 1);

describe("tempvc control panel", () => {
  it("renders the owner line, real numbers, and four control buttons", () => {
    const card = controlPanelCard({
      ...state,
      ownerAvatarUrl: "https://example.test/avatar.png",
    });
    const container = containerOf(card);
    const serialized = JSON.stringify(container);

    expect(container.accent_color).toBe(0xffd43b);
    expect(container.components[0].content).toBe("## Lounge");
    expect(serialized).toContain("-# 👑 Owned by <@owner-1>");
    expect(serialized).toContain("👥 Members: __**3/10**__");
    expect(serialized).toContain("🎚️ Bitrate: __**64 kbps**__");
    expect(serialized).toContain("🔓 Access: __**Open**__");
    expect(serialized).toContain("👁️ Visibility: __**Visible**__");
    expect(serialized).toContain(
      "-# Only the channel owner can use these controls.",
    );

    const details = container.components.find(
      (component: any) => component.type === 9,
    );
    expect(details.accessory.type).toBe(11);
    expect(details.accessory.media.url).toBe("https://example.test/avatar.png");

    const buttons = actionRows(container)[0].components;
    expect(buttons).toHaveLength(4);
    expect(buttons.map((button: any) => button.label)).toEqual([
      "Lock",
      "Hide",
      "Rename",
      "Claim",
    ]);
    expect(buttons[3].disabled).toBe(true);
  });

  it("never stacks two separators", () => {
    const types = containerOf(
      controlPanelCard(state, "Channel locked."),
    ).components.map((component: any) => component.type);

    for (let index = 1; index < types.length; index += 1) {
      expect(types[index] === 14 && types[index - 1] === 14).toBe(false);
    }
  });

  it("keeps the same layout when a change is announced", () => {
    const refreshed = containerOf(controlPanelCard(state, "Channel locked."));
    const buttons = actionRows(refreshed)[0].components;

    expect(refreshed.accent_color).toBe(0xffd43b);
    expect(JSON.stringify(refreshed)).toContain("Channel locked.");
    expect(buttons.map((button: any) => button.label)).toEqual([
      "Lock",
      "Hide",
      "Rename",
      "Claim",
    ]);
  });

  it("changes the accent and the claim control when the owner leaves", () => {
    const container = containerOf(
      controlPanelCard(
        { ...state, ownerPresent: false, memberCount: 2 },
        undefined,
      ),
    );
    const serialized = JSON.stringify(container);
    const buttons = actionRows(container)[0].components;

    expect(serialized).toContain("owner away");
    expect(buttons[3].disabled).toBe(false);
    expect(buttons[3].style).toBe(3);
  });

  it("uses the muted accent while the channel is hidden", () => {
    const container = containerOf(
      controlPanelCard({ ...state, hidden: true, locked: true }),
    );
    const serialized = JSON.stringify(container);

    expect(container.accent_color).toBe(0x4e5058);
    expect(serialized).toContain("🔒 Access: __**Locked**__");
    expect(serialized).toContain("🙈 Visibility: __**Hidden**__");
    expect(actionRows(container)[0].components[0].label).toBe("Unlock");
  });

  it("shows an unlimited member cap as ∞", () => {
    expect(
      JSON.stringify(containerOf(controlPanelCard({ ...state, userLimit: 0 }))),
    ).toContain("👥 Members: __**3/∞**__");
  });
});

describe("tempvc settings cards", () => {
  const generators: TempVcGenerator[] = Array.from({ length: 10 }, (_, i) => ({
    channelId: `gen-${i}`,
    templateName: "{user}'s Channel",
    userLimit: i,
  }));

  it("keeps the generator list inside one section with a notice", () => {
    const card = adminPanelCard(
      null,
      TempVcConfigSchema.parse({ generators }),
      "Added <#gen-0> as a generator.",
    );

    expect(card.flags).toBe(32768);
    expect(JSON.stringify(card)).toContain("7 more not shown.");
  });

  it("renders the module settings as labelled rows", () => {
    const card = configPanelCard(
      TempVcConfigSchema.parse({ createCooldownMs: 15_000 }),
    );
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("**Create cooldown** — 15s");
    expect(serialized).toContain("**Default bitrate** — 64 kbps");
    expect(serialized).toContain("**Max channels** — 50");
  });
});
