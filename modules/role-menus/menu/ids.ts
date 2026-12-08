export const RoleMenuCustomIdPrefix = "lumi:rolemenu";

export type RoleMenuComponent =
  | {
      readonly kind: "button";
      readonly groupId: string;
      readonly optionId: string;
    }
  | { readonly kind: "select"; readonly groupId: string }
  | { readonly kind: "preview"; readonly groupId: string }
  | { readonly kind: "delete"; readonly groupId: string; readonly confirmed: boolean };

export const RoleMenuIds = {
  button(groupId: string, optionId: string): string {
    return `${RoleMenuCustomIdPrefix}:button:${groupId}:${optionId}`;
  },
  select(groupId: string): string {
    return `${RoleMenuCustomIdPrefix}:select:${groupId}`;
  },
  preview(groupId: string): string {
    return `${RoleMenuCustomIdPrefix}:preview:${groupId}`;
  },
  deleteConfirm(groupId: string): string {
    return `${RoleMenuCustomIdPrefix}:delete:confirm:${groupId}`;
  },
  deleteCancel(groupId: string): string {
    return `${RoleMenuCustomIdPrefix}:delete:cancel:${groupId}`;
  },
  parse(customId: string): RoleMenuComponent | null {
    if (!customId.startsWith(`${RoleMenuCustomIdPrefix}:`)) return null;
    const parts = customId.split(":");
    if (parts[0] !== "lumi" || parts[1] !== "rolemenu") return null;
    const kind = parts[2];
    if (kind === "button" && parts[3] && parts[4]) {
      return { kind, groupId: parts[3], optionId: parts[4] };
    }
    if (kind === "select" && parts[3]) {
      return { kind, groupId: parts[3] };
    }
    if (kind === "preview" && parts[3]) {
      return { kind, groupId: parts[3] };
    }
    if (kind === "delete" && parts[3] && parts[4]) {
      return {
        kind,
        groupId: parts[4],
        confirmed: parts[3] === "confirm",
      };
    }
    return null;
  },
};
