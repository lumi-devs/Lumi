import type { ModuleServices } from "@lumi/module-kit";
import type { EconomyConfig } from "./config.js";
import { addBalance, claimReward } from "./store.js";

export const DailyCooldownMs = 24 * 60 * 60 * 1000;

export interface MemberRolePosition {
  id: string;
  position: number;
}

export interface DailyRoleBonus {
  roleId: string;
  amount: bigint;
}

/**
 * Picks the highest-ranked role that has a configured daily bonus. Bonuses are
 * not additive: only one role pays, and the configured cap applies to it.
 */
export function selectDailyRoleBonus(
  config: Pick<EconomyConfig, "dailyRoleBonuses" | "dailyBonusCap">,
  roles: readonly MemberRolePosition[],
): DailyRoleBonus | null {
  let best: MemberRolePosition | null = null;
  for (const role of roles) {
    if (!(role.id in config.dailyRoleBonuses)) continue;
    if (!best || role.position > best.position) best = role;
  }
  if (!best) return null;

  const configured = config.dailyRoleBonuses[best.id] ?? 0;
  const capped =
    config.dailyBonusCap > 0
      ? Math.min(configured, config.dailyBonusCap)
      : configured;
  if (capped <= 0) return null;
  return { roleId: best.id, amount: BigInt(capped) };
}

export interface DailyClaimResult {
  claimed: boolean;
  base: bigint;
  bonus: DailyRoleBonus | null;
  nextAt: Date;
}

/**
 * Claims the daily reward and its highest-role bonus as one logical payout.
 * The `lastDailyAt` compare-and-set in `claimReward` is the single claim gate,
 * so concurrent `/daily` calls can never pay the base or the bonus twice.
 */
export async function claimDailyReward(
  services: ModuleServices,
  guildId: string,
  userId: string,
  config: EconomyConfig,
  roles: readonly MemberRolePosition[],
  now: Date = new Date(),
): Promise<DailyClaimResult> {
  const claimed = await claimReward(
    services,
    guildId,
    userId,
    "lastDailyAt",
    DailyCooldownMs,
    now,
  );
  const nextAt = new Date(now.getTime() + DailyCooldownMs);
  if (!claimed) {
    return { claimed: false, base: 0n, bonus: null, nextAt };
  }

  const base = BigInt(config.dailyAmount);
  await addBalance(services, guildId, userId, base, "daily", "Daily reward");

  const bonus = selectDailyRoleBonus(config, roles);
  if (bonus) {
    await addBalance(
      services,
      guildId,
      userId,
      bonus.amount,
      "daily_role_bonus",
      `Daily role bonus for ${bonus.roleId}`,
    );
  }

  return { claimed: true, base, bonus, nextAt };
}
