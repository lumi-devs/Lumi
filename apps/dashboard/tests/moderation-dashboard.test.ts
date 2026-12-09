import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/server/rpc.js", () => ({
  archiveModerationCase: vi.fn(),
  decideModerationAppeal: vi.fn(),
  fetchModerationAppeals: vi.fn(),
  fetchModerationCase: vi.fn(),
  fetchModerationCases: vi.fn(),
  fetchModerationReconciliation: vi.fn(),
  fetchModerationRestrictions: vi.fn(),
}));

vi.mock("../src/lib/server/audit.js", () => ({ recordAudit: vi.fn() }));

import { recordAudit } from "../src/lib/server/audit.js";
import * as rpc from "../src/lib/server/rpc.js";
import {
  caseListHref,
  decideModerationAppealForGuild,
  loadModerationCaseList,
  moderationCaseQuery,
  parseModerationCaseFilters,
  setModerationCaseArchived,
} from "../src/lib/server/moderation.js";

function url(query = ""): URL {
  return new URL(`https://dashboard.test/guilds/1/cases${query}`);
}

const Defaults = {
  targetId: "",
  moderatorId: "",
  type: "",
  active: "all" as const,
  archived: "exclude" as const,
  from: "",
  to: "",
  cursor: null,
  direction: "older" as const,
};

describe("moderation case filters", () => {
  it("defaults to every unarchived state", () => {
    expect(parseModerationCaseFilters(url())).toEqual(Defaults);
  });

  it("keeps valid filters and drops malformed ids and dates", () => {
    const filters = parseModerationCaseFilters(
      url(
        "?targetId=223456789012345678&moderatorId=bad&type=ban&active=closed&archived=only&from=2026-01-01&to=2026-01-31&cursor=12&dir=newer",
      ),
    );
    expect(filters).toEqual({
      targetId: "223456789012345678",
      moderatorId: "",
      type: "ban",
      active: "closed",
      archived: "only",
      from: "2026-01-01",
      to: "2026-01-31",
      cursor: 12,
      direction: "newer",
    });

    expect(
      parseModerationCaseFilters(url("?from=not-a-date&cursor=-4&active=nope")),
    ).toMatchObject({ from: "", cursor: null, active: "all" });
  });

  it("preserves filters and direction in paging links", () => {
    const filters = parseModerationCaseFilters(
      url("?targetId=223456789012345678&type=warn&archived=include"),
    );
    const href = caseListHref(filters, 7, "older");
    const params = new URLSearchParams(href.slice(1));
    expect(params.get("targetId")).toBe("223456789012345678");
    expect(params.get("type")).toBe("warn");
    expect(params.get("archived")).toBe("include");
    expect(params.get("cursor")).toBe("7");
    expect(params.get("dir")).toBe("older");
  });

  it("sends cursor and direction to the bot", () => {
    const filters = parseModerationCaseFilters(url("?type=ban"));
    expect(moderationCaseQuery(filters, 9, "newer")).toMatchObject({
      type: "ban",
      cursor: 9,
      dir: "newer",
    });
  });
});

describe("moderation dashboard loads and actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps a case page and a bot rejection", async () => {
    vi.mocked(rpc.fetchModerationCases).mockResolvedValueOnce({
      ok: true,
      data: {
        rows: [],
        total: 3,
        limit: 20,
        direction: "older",
        hasOlder: true,
        hasNewer: false,
      },
    });
    await expect(
      loadModerationCaseList("1", "223456789012345678", {
        ...Defaults,
      }),
    ).resolves.toMatchObject({ total: 3, hasOlder: true, error: null });

    vi.mocked(rpc.fetchModerationCases).mockResolvedValueOnce({
      ok: false,
      error: "forbidden",
    });
    await expect(
      loadModerationCaseList("1", "223456789012345678", {
        ...Defaults,
      }),
    ).resolves.toMatchObject({
      rows: [],
      error: expect.stringContaining("moderation staff permit"),
    });
  });

  it("archives a case and records a dashboard audit entry", async () => {
    vi.mocked(rpc.archiveModerationCase).mockResolvedValueOnce({
      ok: true,
      data: { archived: true, changed: true },
    });

    await expect(
      setModerationCaseArchived("1", "223456789012345678", 4, true),
    ).resolves.toEqual({ ok: true, success: "Case #4 archived." });
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "dashboard.moderation.case.archive",
        targetId: "4",
      }),
    );
  });

  it("reports a repeated appeal decision without claiming a new reversal", async () => {
    vi.mocked(rpc.decideModerationAppeal).mockResolvedValueOnce({
      ok: true,
      data: {
        record: null,
        detail: "This appeal was already decided.",
        alreadyDecided: true,
      },
    });

    await expect(
      decideModerationAppealForGuild(
        "1",
        "223456789012345678",
        4,
        "uphold",
        "",
      ),
    ).resolves.toEqual({
      ok: true,
      success: "The appeal for case #4 was already decided.",
    });
  });
});
