import type { ButtonBuilder } from "discord.js";
import { describe, expect, it } from "vitest";
import { buildStatsActionRows, type StatsState } from "../render.js";

const state: StatsState = {
  sub: "top",
  view: "overview",
  lookback: "7d",
  ownerId: "owner-1",
  target: "message-users",
  page: 2,
};

function buttonId(button: ButtonBuilder | undefined): string {
  return (button?.data as { custom_id?: string } | undefined)?.custom_id ?? "";
}

function pageButtons(target: StatsState, totalPages: number): ButtonBuilder[] {
  const rows = buildStatsActionRows(target, totalPages);
  const last = rows.at(-1);
  if (!last) throw new Error("missing pagination row");
  return last.components as ButtonBuilder[];
}

describe("stats top pagination", () => {
  it("disables Next on the last page", () => {
    const [, , next] = pageButtons(state, 2);
    expect(next?.data.disabled).toBe(true);
    expect(buttonId(next)).toContain(":2");
  });

  it("keeps Next enabled before the last page", () => {
    const [, , next] = pageButtons({ ...state, page: 1 }, 3);
    expect(next?.data.disabled).toBe(false);
    expect(buttonId(next)).toContain(":2");
  });

  it("caps the Next target at the last page", () => {
    const [, , next] = pageButtons({ ...state, page: 5 }, 3);
    expect(buttonId(next)).toContain(":3");
  });
});
