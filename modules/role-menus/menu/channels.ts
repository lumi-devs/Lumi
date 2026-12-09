import type { Message } from "discord.js";

export interface ReadableMessageChannel {
  readonly messages: {
    fetch(messageId: string): Promise<Message>;
  };
}

export function isReadableMessageChannel(
  value: unknown,
): value is ReadableMessageChannel {
  if (!value || typeof value !== "object") return false;
  const messages = (value as { messages?: unknown }).messages;
  return Boolean(
    messages &&
    typeof messages === "object" &&
    "fetch" in messages &&
    typeof (messages as { fetch?: unknown }).fetch === "function",
  );
}
