/**
 * Single source of truth for every customId the tickets module can emit.
 *
 * Layout: `tickets:<kind>:<action>[:<arg>...]`
 *
 * `TicketIdSpecs` declares the kind, action, and ordered parameter list for each
 * emitter. `TicketIds` builds ids from a spec, `parseTicketId` reverses the
 * process, and `TicketRouteHandlers` in `interactions.ts` is typed against the
 * derived `TicketRouteKey` union so a new emitter without a handler fails to
 * compile and a handler without an emitter fails the routing test.
 */

export interface TicketIdSpec {
  readonly kind: string;
  readonly action: string;
  /** Ordered argument names appended after `<kind>:<action>`. */
  readonly params: readonly string[];
}

export const TicketIdSpecs = {
  panelSelect: { kind: "panel", action: "select", params: ["panelId"] },
  panelOpen: {
    kind: "panel",
    action: "open",
    params: ["panelId", "categoryId"],
  },
  modalOpen: {
    kind: "modal",
    action: "open",
    params: ["panelId", "categoryId"],
  },
  openMenu: { kind: "open", action: "menu", params: ["token", "questionIndex"] },
  openSkip: { kind: "open", action: "skip", params: ["token", "questionIndex"] },
  openModal: { kind: "open", action: "modal", params: ["token"] },
  closeConfirm: { kind: "close", action: "confirm", params: ["ticketId"] },
  closeCancel: { kind: "close", action: "cancel", params: ["ticketId"] },
  feedback: { kind: "feedback", action: "rate", params: ["ticketId", "rating"] },
  prioritySet: {
    kind: "priority",
    action: "set",
    params: ["ticketId"],
  },
} as const satisfies Record<string, TicketIdSpec>;

export type TicketIdName = keyof typeof TicketIdSpecs;

/** e.g. `"panel:select" | "panel:open" | "modal:open" | ...` */
export type TicketRouteKey = {
  [K in TicketIdName]: `${(typeof TicketIdSpecs)[K]["kind"]}:${(typeof TicketIdSpecs)[K]["action"]}`;
}[TicketIdName];

const Prefix = "tickets";

function assertSegment(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.includes(":")) {
    throw new Error(`Invalid ticket customId segment: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

export function buildTicketId(
  name: TicketIdName,
  args: readonly (string | number)[],
): string {
  const spec = TicketIdSpecs[name];
  if (args.length !== spec.params.length) {
    throw new Error(
      `Ticket customId "${name}" expects ${spec.params.length} argument(s), received ${args.length}`,
    );
  }
  return [
    Prefix,
    spec.kind,
    spec.action,
    ...args.map((arg) => assertSegment(String(arg))),
  ].join(":");
}

export interface ParsedTicketId {
  readonly name: TicketIdName;
  readonly route: TicketRouteKey;
  readonly args: readonly string[];
}

const SpecEntries = Object.entries(TicketIdSpecs) as ReadonlyArray<
  [TicketIdName, TicketIdSpec]
>;

export function parseTicketId(customId: string): ParsedTicketId | null {
  if (typeof customId !== "string") return null;
  const [prefix, kind, action, ...args] = customId.split(":");
  if (prefix !== Prefix || !kind || !action) return null;
  const match = SpecEntries.find(
    ([, spec]) => spec.kind === kind && spec.action === action,
  );
  if (!match) return null;
  const [name, spec] = match;
  if (args.length !== spec.params.length) return null;
  if (args.some((arg) => arg.length === 0 || arg.includes(":"))) return null;
  return { name, route: `${kind}:${action}` as TicketRouteKey, args };
}

export const TicketIds = {
  panelSelect: (panelId: string) => buildTicketId("panelSelect", [panelId]),
  panelOpen: (panelId: string, categoryId: string) =>
    buildTicketId("panelOpen", [panelId, categoryId]),
  modalOpen: (panelId: string, categoryId: string) =>
    buildTicketId("modalOpen", [panelId, categoryId]),
  openMenu: (token: string, questionIndex: number) =>
    buildTicketId("openMenu", [token, questionIndex]),
  openSkip: (token: string, questionIndex: number) =>
    buildTicketId("openSkip", [token, questionIndex]),
  openModal: (token: string) => buildTicketId("openModal", [token]),
  closeConfirm: (ticketId: string) =>
    buildTicketId("closeConfirm", [ticketId]),
  closeCancel: (ticketId: string) => buildTicketId("closeCancel", [ticketId]),
  feedback: (ticketId: string, rating: number) =>
    buildTicketId("feedback", [ticketId, rating]),
  prioritySet: (ticketId: string) =>
    buildTicketId("prioritySet", [ticketId]),
} as const;
