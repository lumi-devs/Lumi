import type { ModuleServices } from "@lumi/module-kit";
import { safeRegexTest } from "@lumi/module-kit";
import { cardCreateOptions, makeInfoCard } from "@lumi/ui";
import type { ThreadChannel } from "discord.js";
import { warnInvalidRegexPatterns } from "../../shared/regex-warnings.js";
import type { TicketsConfig } from "./config.js";
import { escapeHtml } from "./html.js";
import type { TicketRecord } from "./repository.js";

/**
 * Applies every auto-tag whose regex matches `text` to the ticket.
 *
 * The tag list is served from the tickets tag cache in `@lumi/db`; the applied
 * tag ids are loaded once per call instead of once per tag.
 */
export async function applyAutoTags(
  services: ModuleServices,
  config: TicketsConfig,
  ticket: TicketRecord,
  thread: ThreadChannel,
  text: string,
): Promise<string[]> {
  if (!config.autoTagEnabled || !text.trim()) return [];

  const tags = await services.db.tickets
    .listAutoTags(ticket.guildId)
    .catch(() => []);
  if (tags.length === 0) return [];

  warnInvalidRegexPatterns(
    services,
    "tickets",
    ticket.guildId,
    "auto-tag",
    tags.flatMap((tag) => (tag.regex ? [tag.regex] : [])),
  );

  const matching = tags.filter(
    (tag) => tag.regex && safeRegexTest(tag.regex, text),
  );
  if (matching.length === 0) return [];

  const appliedIds = new Set(
    await services.db.tickets
      .listTagApplicationTagIds(ticket.id)
      .catch(() => []),
  );
  const pending = matching.filter((tag) => !appliedIds.has(tag.id));
  if (pending.length === 0) return [];

  // Claim every matching tag in one write before posting replies, so two
  // replicas cannot both answer the same message.
  await services.db.tickets
    .createTagApplications(
      ticket.id,
      pending.map((tag) => tag.id),
    )
    .catch(() => undefined);

  const applied: string[] = [];
  for (const tag of pending) {
    const card = makeInfoCard(`📎 ${tag.name}`, tag.content, {
      subtitle: "Auto-tag reply",
      footer: "Matched automatically from this ticket's messages",
    });
    const message = await thread
      .send(cardCreateOptions(card))
      .catch(() => null);
    if (!message) continue;
    applied.push(tag.name);
    await services.db.tickets
      .createMessages([
        {
          ticketId: ticket.id,
          messageId: message.id,
          authorId: services.client.user?.id ?? "system",
          authorName: "Lumi",
          content: escapeHtml(`📎 ${tag.name}\n${tag.content}`),
          attachments: [],
        },
      ])
      .catch(() => undefined);
  }

  return applied;
}
