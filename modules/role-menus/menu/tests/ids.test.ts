import { describe, expect, it } from "vitest";
import { RoleMenuIds } from "../ids.ts";

describe("role menu custom ids", () => {
  it("round-trips member option buttons and the select menu", () => {
    expect(RoleMenuIds.parse(RoleMenuIds.button("group-1", "option-1"))).toEqual(
      { kind: "button", groupId: "group-1", optionId: "option-1" },
    );
    expect(RoleMenuIds.parse(RoleMenuIds.select("group-1"))).toEqual({
      kind: "select",
      groupId: "group-1",
    });
  });

  it("round-trips the admin preview", () => {
    expect(RoleMenuIds.parse(RoleMenuIds.preview("group-1", "user-1"))).toEqual(
      {
        kind: "preview",
        groupId: "group-1",
        userId: "user-1",
      },
    );
  });

  it("round-trips both delete answers", () => {
    expect(
      RoleMenuIds.parse(RoleMenuIds.deleteConfirm("group-1", "user-1")),
    ).toEqual({
      kind: "delete",
      groupId: "group-1",
      userId: "user-1",
      confirmed: true,
    });
    expect(
      RoleMenuIds.parse(RoleMenuIds.deleteCancel("group-1", "user-1")),
    ).toEqual({
      kind: "delete",
      groupId: "group-1",
      userId: "user-1",
      confirmed: false,
    });
  });

  it("round-trips list pagination", () => {
    expect(
      RoleMenuIds.parse(`${RoleMenuIds.listPrefix("user-1")}:next:2`),
    ).toEqual({
      kind: "list",
      userId: "user-1",
      page: 2,
    });
  });

  it("ignores foreign and malformed ids", () => {
    expect(RoleMenuIds.parse("lumi:panic:confirm:1:2")).toBeNull();
    expect(RoleMenuIds.parse("lumi:rolemenu:preview")).toBeNull();
    expect(RoleMenuIds.parse("lumi:rolemenu:preview:group-1")).toBeNull();
    expect(RoleMenuIds.parse("lumi:rolemenu:delete:confirm")).toBeNull();
    expect(
      RoleMenuIds.parse("lumi:rolemenu:delete:confirm:group-1"),
    ).toBeNull();
  });
});
