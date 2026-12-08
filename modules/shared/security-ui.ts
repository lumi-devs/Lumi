import { StatusGlyphs } from "@lumi/ui";
import type { JoinAction, SecurityResponse } from "./security.js";
import { windowLabel } from "./ui-text.js";

const ResponseLabels: Record<SecurityResponse, string> = {
  log: "Log only",
  quarantine: "Quarantine",
  ban: "Ban",
  "revoke-trust": "Revoke trust",
};

const JoinActionLabels: Record<JoinAction, string> = {
  log: "Log only",
  kick: "Kick",
  timeout: "Timeout",
  quarantine: "Quarantine",
};

export const responseLabel = (response: SecurityResponse): string =>
  ResponseLabels[response];

export const joinActionLabel = (action: JoinAction): string =>
  JoinActionLabels[action];

export function counterStoreLabel(healthy: boolean): string {
  return healthy
    ? `${StatusGlyphs.online} Distributed`
    : `${StatusGlyphs.degraded} Degraded · counted in this process only`;
}

export function thresholdLabel(
  limit: number,
  windowSeconds: number,
  response: string,
): string {
  const window = windowLabel(windowSeconds);
  const per = window.startsWith("1 ") ? window.slice(2) : window;
  return `${limit} per ${per} → ${response}`;
}

export function gateLabel(
  configured: boolean,
  action: string,
  fallback = "Off",
): string {
  return configured ? action : fallback;
}
