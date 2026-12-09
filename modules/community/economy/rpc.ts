import { randomUUID } from "node:crypto";
import type {
  ModuleRpcContext,
  ModuleRpcRoute,
  ModuleServices,
} from "@lumi/module-kit";
import {
  authorizeDashboardActor,
  type DashboardActor,
  isSnowflakeId,
} from "../../shared/dashboard-auth.js";
import { resolveLeaderboardNames } from "../../shared/leaderboard.js";
import { type AdjustAction, adjustBalance } from "./adjust.js";
import { getEconomyConfig } from "./config.js";
import { LeaderboardPerPage, loadLeaderboardPage } from "./leaderboard.js";
import {
  type LotteryDrawRecord,
  type LotteryPool,
  readLastLotteryDraw,
  readLotteryPool,
} from "./lottery.js";

const PathPrefix = "/api/v1/guilds/:guildId/economy";
const MaxReasonLength = 200;
const MaxOperationIdLength = 64;
const MaxPage = 1000;
const AmountPattern = /^\d{1,19}$/;
const OperationIdPattern = new RegExp(
  `^[A-Za-z0-9_-]{1,${MaxOperationIdLength}}$`,
);
const AdjustActions: ReadonlySet<string> = new Set<AdjustAction>([
  "add",
  "remove",
  "set",
]);

/** HTTP status per `adjustBalance` rejection so the dashboard can explain it. */
const AdjustFailureStatus: Record<string, number> = {
  invalid_amount: 400,
  invalid_reason: 400,
  negative_balance: 400,
  overflow: 409,
  insufficient_funds: 409,
  operation_conflict: 409,
};

type Body = Record<string, unknown>;

function isRecord(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function iso(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString();
}

function pageParam(value: string | null): number {
  const parsed = Number(value ?? "1");
  return Number.isInteger(parsed) && parsed >= 1
    ? Math.min(parsed, MaxPage)
    : 1;
}

async function readBody(ctx: ModuleRpcContext): Promise<Body | null> {
  try {
    const body = await ctx.readJsonBody();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

async function authorizeRead(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<DashboardActor | null> {
  const result = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    ctx.url.searchParams.get("actorId"),
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return result.actor;
}

async function authorizeWrite(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<{ body: Body; actor: DashboardActor } | null> {
  const body = await readBody(ctx);
  if (!body) {
    ctx.finish(400, { error: "invalid_body" });
    return null;
  }
  const result = await authorizeDashboardActor(
    services,
    ctx.params.guildId ?? "",
    body.actorId,
  );
  if (!result.ok) {
    ctx.finish(result.status, { error: result.error });
    return null;
  }
  return { body, actor: result.actor };
}

function lotteryPoolPayload(pool: LotteryPool) {
  return {
    drawId: pool.drawId,
    totalTickets: pool.totalTickets,
    pot: pool.pot,
    participants: Object.keys(pool.tickets).length,
    drawAt: iso(pool.drawAt),
    createdAt: iso(pool.createdAt),
  };
}

function lotteryDrawPayload(draw: LotteryDrawRecord) {
  return {
    drawId: draw.drawId,
    winnerId: draw.winnerId,
    payout: draw.payout,
    burned: draw.burned,
    totalTickets: draw.totalTickets,
    drawnAt: iso(draw.drawnAt),
  };
}

async function handleState(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeRead(ctx, services);
  if (!actor) return;

  const guildId = actor.guild.id;
  const [config, pool, lastDraw] = await Promise.all([
    getEconomyConfig(services, guildId),
    readLotteryPool(services, guildId),
    readLastLotteryDraw(services, guildId),
  ]);

  ctx.finish(200, {
    currency: { name: config.currencyName, symbol: config.currencySymbol },
    lottery: {
      enabled: config.lotteryEnabled,
      ticketPrice: config.lotteryTicketPrice,
      maxTickets: config.lotteryMaxTickets,
      maxTicketsPerUser: config.lotteryMaxTicketsPerUser,
      houseEdge: config.lotteryHouseEdge,
      pool: pool ? lotteryPoolPayload(pool) : null,
      lastDraw: lastDraw ? lotteryDrawPayload(lastDraw) : null,
    },
  });
}

async function handleLeaderboard(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const actor = await authorizeRead(ctx, services);
  if (!actor) return;

  const page = await loadLeaderboardPage(
    services,
    actor.guild,
    pageParam(ctx.url.searchParams.get("page")),
  );
  const names =
    page.rows.length > 0
      ? await resolveLeaderboardNames(
          actor.guild,
          page.rows.map((row) => row.userId),
        )
      : new Map<string, string>();

  ctx.finish(200, {
    page: page.page,
    totalPages: page.totalPages,
    total: page.total,
    perPage: LeaderboardPerPage,
    rows: page.rows.map((row) => ({
      userId: row.userId,
      name: names.get(row.userId) ?? null,
      balance: row.balance.toString(),
    })),
  });
}

async function handleAdjust(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const input = await authorizeWrite(ctx, services);
  if (!input) return;
  const { body, actor } = input;

  const action = body.action;
  if (typeof action !== "string" || !AdjustActions.has(action)) {
    ctx.finish(400, { error: "invalid_action" });
    return;
  }
  if (!isSnowflakeId(body.targetId)) {
    ctx.finish(400, { error: "invalid_target" });
    return;
  }
  const rawAmount =
    typeof body.amount === "number" ? String(body.amount) : body.amount;
  const amount = typeof rawAmount === "string" ? rawAmount.trim() : "";
  if (!AmountPattern.test(amount)) {
    ctx.finish(400, { error: "invalid_amount" });
    return;
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length === 0 || reason.length > MaxReasonLength) {
    ctx.finish(400, { error: "invalid_reason" });
    return;
  }
  const rawOperationId = body.operationId;
  let operationId: string;
  if (rawOperationId === undefined) {
    operationId = randomUUID();
  } else if (
    typeof rawOperationId === "string" &&
    OperationIdPattern.test(rawOperationId)
  ) {
    operationId = rawOperationId;
  } else {
    ctx.finish(400, { error: "invalid_operation_id" });
    return;
  }

  const target = await actor.guild.members
    .fetch(body.targetId)
    .catch(() => null);
  if (!target) {
    ctx.finish(404, { error: "member_not_found" });
    return;
  }
  if (target.user.bot) {
    ctx.finish(400, { error: "bot_target" });
    return;
  }

  const guildId = actor.guild.id;
  const config = await getEconomyConfig(services, guildId);
  let result: Awaited<ReturnType<typeof adjustBalance>>;
  try {
    result = await adjustBalance(services, {
      guildId,
      targetId: target.id,
      adminId: actor.userId,
      action: action as AdjustAction,
      amount: BigInt(amount),
      reason,
      operationId,
      config,
    });
  } catch {
    ctx.finish(500, { error: "internal_error" });
    return;
  }

  if (!result.ok) {
    ctx.finish(AdjustFailureStatus[result.reason] ?? 400, {
      error: result.reason,
    });
    return;
  }

  ctx.finish(200, {
    adjustment: {
      targetId: target.id,
      action,
      amount,
      balanceBefore: result.balanceBefore.toString(),
      balanceAfter: result.balanceAfter.toString(),
      replayed: result.replayed,
    },
  });
}

export const economyRpcRoutes: readonly ModuleRpcRoute[] = [
  {
    path: `${PathPrefix}/state`,
    method: "GET",
    handler: handleState,
  },
  {
    path: `${PathPrefix}/leaderboard`,
    method: "GET",
    handler: handleLeaderboard,
  },
  {
    path: `${PathPrefix}/adjust`,
    method: "POST",
    handler: handleAdjust,
  },
];
