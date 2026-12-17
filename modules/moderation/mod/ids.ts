export const ModIds = {
  appealOpen: "mod:appeal:open",
  appealReasonPrefix: "mod:appeal:reason:",
  appealReason: (caseNumber: number) => `mod:appeal:reason:${caseNumber}`,
  appealDecidePrefix: "mod:appeal:decide:",
  appealDecide: (
    caseNumber: number,
    decision: "uphold" | "reduce" | "revoke",
  ) => `mod:appeal:decide:${caseNumber}:${decision}`,
  casesPrefix: "mod:cases:",
  cases: (targetId: string, viewerId: string) =>
    `mod:cases:${targetId}:${viewerId}`,
  caseSearchPrefix: "mod:casesearch:",
  caseSearch: (token: string) => `mod:casesearch:${token}`,
} as const;
