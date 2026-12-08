import type { ModuleServices } from "@lumi/module-kit";
import { formatDurationWords as formatDuration } from "../../shared/duration.js";
import type { TicketsConfig } from "./config.js";
import { getTicketsConfig } from "./config.js";
import {
  countOpenTickets,
  countOpenTicketsForCategory,
  countOpenTicketsInCategory,
  findCategory,
  findLatestTicketForUserCategory,
  findPanel,
  isBlacklisted,
  type TicketCategoryRecord,
  type TicketPanelRecord,
} from "./repository.js";

export interface OpenPolicyInput {
  guildId: string;
  userId: string;
  roleIds: readonly string[];
  panelId: string;
  categoryId: string;
  now?: Date;
}

export type OpenPolicyResult =
  | {
      ok: true;
      config: TicketsConfig;
      panel: TicketPanelRecord;
      category: TicketCategoryRecord;
    }
  | { ok: false; title: string; body: string };

export function feedbackEnabledFor(
  config: TicketsConfig,
  category: TicketCategoryRecord | null | undefined,
): boolean {
  return config.feedbackEnabled && (category?.feedbackEnabled ?? true);
}

export function claimingEnabledFor(
  category: TicketCategoryRecord | null | undefined,
): boolean {
  return category?.claimingEnabled ?? true;
}

function roleList(ids: readonly string[]): string {
  return ids.map((id) => `<@&${id}>`).join(", ");
}

export async function validateTicketOpen(
  services: ModuleServices,
  input: OpenPolicyInput,
): Promise<OpenPolicyResult> {
  const panel = await findPanel(services, input.panelId);
  if (!panel || panel.guildId !== input.guildId) {
    return {
      ok: false,
      title: "Panel missing",
      body: "This ticket panel was deleted. Ask an administrator to post a new one with `/ticket setup panel`.",
    };
  }

  const category = await findCategory(
    services,
    input.guildId,
    input.categoryId,
  );
  if (!category?.enabled || !panel.categoryIds.includes(category.id)) {
    return {
      ok: false,
      title: "Category unavailable",
      body: "That category was removed from this panel. Pick another category from the panel.",
    };
  }

  const config = await getTicketsConfig(services, input.guildId);
  if (await isBlacklisted(services, input.guildId, input.userId)) {
    return {
      ok: false,
      title: "Tickets restricted",
      body: "You are blacklisted from opening tickets in this server. Ask an administrator to review the blacklist.",
    };
  }

  const missingRoles = category.requiredRoleIds.filter(
    (roleId) => !input.roleIds.includes(roleId),
  );
  if (missingRoles.length > 0) {
    return {
      ok: false,
      title: "Role required",
      body: `You need ${roleList(missingRoles)} to open a **${category.name}** ticket. Ask an administrator to grant it.`,
    };
  }

  const openCount = await countOpenTickets(
    services,
    input.guildId,
    input.userId,
  );
  if (openCount >= config.maxOpenPerUser) {
    return {
      ok: false,
      title: "Open ticket limit",
      body: `You already have ${openCount} of ${config.maxOpenPerUser} open tickets. Close one with \`/ticket close\` before opening another.`,
    };
  }

  if (category.memberLimit > 0) {
    const categoryOpen = await countOpenTicketsForCategory(
      services,
      input.guildId,
      input.userId,
      category.id,
    );
    if (categoryOpen >= category.memberLimit) {
      return {
        ok: false,
        title: "Category limit",
        body: `You already have ${categoryOpen} of ${category.memberLimit} open **${category.name}** tickets. Close one before opening another.`,
      };
    }
  }

  if (category.totalLimit > 0) {
    const totalOpen = await countOpenTicketsInCategory(
      services,
      input.guildId,
      category.id,
    );
    if (totalOpen >= category.totalLimit) {
      return {
        ok: false,
        title: "Category full",
        body: `**${category.name}** has ${totalOpen} of ${category.totalLimit} open tickets. Try again once staff close one.`,
      };
    }
  }

  if (category.cooldownSeconds > 0) {
    const latest = await findLatestTicketForUserCategory(
      services,
      input.guildId,
      input.userId,
      category.id,
    );
    if (latest) {
      const created = new Date(latest.createdAt).getTime();
      const now = (input.now ?? new Date()).getTime();
      const elapsed = Math.max(0, Math.floor((now - created) / 1000));
      if (Number.isFinite(created) && elapsed < category.cooldownSeconds) {
        return {
          ok: false,
          title: "Cooldown active",
          body: `Wait ${formatDuration(category.cooldownSeconds - elapsed)} before opening another **${category.name}** ticket.`,
        };
      }
    }
  }

  return { ok: true, config, panel, category };
}
