import type { CardReply } from "@lumi/ui";
import type { TempVcInteraction } from "./types.js";

export { replyError, replySuccess } from "../../shared/replies.js";

export async function showCard(
  interaction: TempVcInteraction,
  card: CardReply,
): Promise<void> {
  if (interaction.isModalSubmit() && !interaction.isFromMessage()) {
    await interaction.reply(card).catch(() => undefined);
    return;
  }
  try {
    await interaction.update(card);
  } catch {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(card).catch(() => undefined);
    } else {
      await interaction.reply(card).catch(() => undefined);
    }
  }
}
