import { describe, expect, it } from "vitest";
import {
  parseTicketFilters,
  ticketListHref,
  type TicketFilters,
} from "../src/lib/server/tickets.js";

function url(query: string): URL {
  return new URL(`https://dashboard.test/guilds/1/tickets${query}`);
}

const Defaults: TicketFilters = {
  status: "open",
  categoryId: null,
  priority: null,
  unassigned: false,
  page: 1,
};

describe("ticket list filters", () => {
  it("defaults to open tickets on the first page", () => {
    expect(parseTicketFilters(url(""))).toEqual(Defaults);
  });

  it("keeps the supported status, category, priority, and assignment filters", () => {
    const filters = parseTicketFilters(
      url("?status=all&category=abc123&priority=urgent&unassigned=1&page=3"),
    );
    expect(filters).toEqual({
      status: "all",
      categoryId: "abc123",
      priority: "urgent",
      unassigned: true,
      page: 3,
    });
  });

  it("drops unsupported values and bounds the page", () => {
    expect(
      parseTicketFilters(url("?status=deleted&category=%3Cscript%3E")),
    ).toMatchObject({
      status: "open",
      categoryId: null,
    });
    expect(parseTicketFilters(url("?priority=nope"))).toMatchObject({
      priority: null,
    });
    expect(parseTicketFilters(url("?page=0")).page).toBe(1);
    expect(parseTicketFilters(url("?page=-8")).page).toBe(1);
    expect(parseTicketFilters(url("?page=999")).page).toBe(100);
    expect(parseTicketFilters(url("?page=abc")).page).toBe(1);
  });
});

describe("ticket list links", () => {
  it("omits default values from the query string", () => {
    expect(ticketListHref(Defaults, 1)).toBe("?");
    expect(ticketListHref(Defaults, 2)).toBe("?page=2");
  });

  it("preserves filters when paging", () => {
    const filters: TicketFilters = {
      ...Defaults,
      status: "closed",
      categoryId: "abc123",
      priority: "high",
      unassigned: true,
    };
    const href = ticketListHref(filters, 4);
    const params = new URLSearchParams(href.slice(1));
    expect(params.get("status")).toBe("closed");
    expect(params.get("category")).toBe("abc123");
    expect(params.get("priority")).toBe("high");
    expect(params.get("unassigned")).toBe("1");
    expect(params.get("page")).toBe("4");
  });
});
