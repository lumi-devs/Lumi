import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { describe, expect, it } from "vitest";
import { findMissingPermissions } from "../../packages/module-kit/src/permissions.ts";

describe("findMissingPermissions", () => {
  it("names every required flag a member does not hold", () => {
    const held = new PermissionsBitField(PermissionFlagsBits.ManageMessages);

    expect(
      findMissingPermissions(
        [
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.BanMembers,
        ],
        held,
      ),
    ).toEqual(["BanMembers"]);
  });

  it("reports nothing when the member holds Administrator", () => {
    const held = new PermissionsBitField(PermissionFlagsBits.Administrator);

    expect(
      findMissingPermissions(
        [
          PermissionFlagsBits.ManageRoles,
          PermissionFlagsBits.KickMembers,
          PermissionFlagsBits.ModerateMembers,
        ],
        held,
      ),
    ).toEqual([]);
  });

  it("reports nothing when no permissions are required", () => {
    expect(findMissingPermissions([], null)).toEqual([]);
  });

  it("reports every required flag when permissions are unknown", () => {
    expect(
      findMissingPermissions([PermissionFlagsBits.ViewChannel], null),
    ).toEqual(["ViewChannel"]);
  });
});
