import {
  type CardReply,
  cardMessage,
  ephemeralCard,
  makeErrorCard,
  makeSuccessCard,
} from "@lumi/ui";
import type { Interaction } from "discord.js";

/**
 * Minimal interaction-like target that supports sending an ephemeral card reply.
 */
export type ReplyTarget =
  | Interaction
  | {
      deferred?: boolean;
      replied?: boolean;
      reply: (payload: CardReply) => Promise<unknown>;
      editReply?: (payload: ReturnType<typeof cardMessage>) => Promise<unknown>;
    };

async function sendEphemeralCard(
  target: ReplyTarget,
  card: CardReply,
): Promise<void> {
  const payload = ephemeralCard(card);
  if ("isRepliable" in target) {
    if (!target.isRepliable()) return;
    if (target.deferred || target.replied) {
      await target.editReply(cardMessage(payload)).catch(() => undefined);
      return;
    }
    await target.reply(payload).catch(() => undefined);
    return;
  }
  if ((target.deferred || target.replied) && target.editReply) {
    await target.editReply(cardMessage(payload)).catch(() => undefined);
    return;
  }
  await target.reply(payload).catch(() => undefined);
}

/**
 * Replies (or edits a deferred reply) with an ephemeral error card.
 */
export async function replyError(
  interaction: ReplyTarget,
  title: string,
  body: string,
): Promise<void> {
  await sendEphemeralCard(interaction, makeErrorCard(title, body));
}

/**
 * Replies (or edits a deferred reply) with an ephemeral success card.
 */
export async function replySuccess(
  interaction: ReplyTarget,
  title: string,
  body: string,
): Promise<void> {
  await sendEphemeralCard(interaction, makeSuccessCard(title, body));
}
