import { describe, expect, it } from "vitest";
import {
  closeConfirmCard,
  panelCard,
  ticketClosedCard,
  ticketInfoCard,
  ticketOpenedCard,
} from "../panel.ts";
import type {
  TicketCategoryRecord,
  TicketPanelRecord,
  TicketRecord,
} from "../repository.ts";

const category: TicketCategoryRecord = {
  id: "category-1",
  guildId: "guild-1",
  name: "Support",
  emoji: "🎫",
  description: "Account and access help",
  staffRoleIds: [],
  pingRoleIds: [],
  requiredRoleIds: [],
  questions: [],
  namingTemplate: "ticket-{number}",
  defaultPriority: "normal",
  openingMessage: null,
  cooldownSeconds: 0,
  memberLimit: 0,
  totalLimit: 0,
  claimingEnabled: true,
  feedbackEnabled: true,
  position: 0,
  enabled: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const ticket: TicketRecord = {
  id: "ticket-1",
  guildId: "guild-1",
  categoryId: category.id,
  category,
  channelId: "channel-1",
  userId: "user-1",
  status: "closed",
  claimedBy: "user-2",
  claimedAt: new Date(),
  firstResponseAt: null,
  firstResponseBy: null,
  priority: "high",
  subject: "Cannot log in",
  closeReason: "Resolved",
  closedBy: "user-2",
  closedAt: new Date(),
  transcriptUrl: "https://example.com/transcript",
  feedback: 4,
  feedbackComment: "Fast help",
  lastActivityAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
};

const panel: TicketPanelRecord = {
  id: "panel-1",
  guildId: "guild-1",
  channelId: "channel-1",
  messageId: null,
  title: "Support",
  description: "Open a ticket for help",
  categoryIds: [category.id],
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("ticket cards", () => {
  it("builds every card inside the section limits", () => {
    expect(panelCard(panel, [category]).components).toHaveLength(1);
    expect(
      ticketOpenedCard(
        ticket,
        category,
        ["I cannot log in"],
        [{ type: "text", label: "What happened?", required: true, style: "long" }],
        "user-1",
        ["role-1"],
      ).components,
    ).toHaveLength(1);
    expect(ticketInfoCard(ticket, 3).components).toHaveLength(1);
    expect(closeConfirmCard(ticket).components).toHaveLength(1);
    expect(
      ticketClosedCard(
        {
          ticket,
          transcript: {
            bytes: 2048,
            truncated: false,
            renderedMessages: 4,
            totalMessages: 4,
            renderedNotes: 1,
            totalNotes: 1,
          },
          transcriptUrl: "https://example.com/transcript",
          threadArchived: true,
        },
        "user-1",
      ).components,
    ).toHaveLength(1);
  });
});
