import {
  type CardReply,
  makeInfoCard,
  makeSuccessCard,
} from "@lumi/ui";

type AfkStatus = "set" | "updated" | "already";

const statusCard = (
  status: AfkStatus,
  reason: string,
): CardReply => {
  if (status === "already") {
    return makeInfoCard("Already AFK", [
      { rows: [{ label: "Reason", value: reason }] },
    ]);
  }
  return makeSuccessCard(
    status === "updated" ? "AFK updated" : "AFK set",
    [{ rows: [{ label: "Reason", value: reason }] }],
    { subtitle: "Mentions will show this reason." },
  );
};

export const sanitizeAfkReason = (reason: string, max: number): string => {
  const collapsed =
    reason
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join(" ")
      .replace(/\s+/g, " ") || "AFK";
  return collapsed.length > max ? collapsed.slice(0, max) : collapsed;
};

export const formatAfkDuration = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);
  return parts.join(" ");
};

export const buildAfkStatusCard = (
  status: AfkStatus,
  reason: string,
): CardReply => statusCard(status, reason);

export const buildAfkRemovalCard = (duration: string): CardReply =>
  makeSuccessCard(
    "Welcome back",
    [{ rows: [{ label: "Away for", value: duration }] }],
    { subtitle: "AFK removed." },
  );

export const buildAfkMentionCard = (
  name: string,
  reason: string,
  duration: string,
): CardReply => ({
  ...makeInfoCard(`💤 ${name} is AFK`, [
    {
      rows: [
        { label: "Reason", value: reason },
        { label: "Away for", value: duration },
      ],
    },
  ]),
  allowedMentions: { repliedUser: true },
});
