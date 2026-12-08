import type { ModuleServices } from "@lumi/module-kit";

export const EconomyCapability = "economy";
export const EconomyCapabilityVersion = "1.0.0";

export interface EconomyLedgerEntry {
  type: string;
  description?: string | null;
}

export interface EconomyCapabilityApi {
  debit(
    guildId: string,
    userId: string,
    amount: bigint,
    options?: { ledger?: EconomyLedgerEntry },
  ): Promise<boolean>;
  credit(
    guildId: string,
    userId: string,
    amount: bigint,
    options?: { ledger?: EconomyLedgerEntry },
  ): Promise<void>;
  refund(
    guildId: string,
    userId: string,
    amount: bigint,
    ledger?: EconomyLedgerEntry,
  ): Promise<void>;
}

export function provideEconomyCapability(
  services: ModuleServices,
): (() => void) | null {
  const registry = services.capabilities;
  if (!registry) return null;

  const ledger = services.db.economy;
  return registry.provide<EconomyCapabilityApi>(
    EconomyCapability,
    {
      debit: (guildId, userId, amount, options) =>
        ledger.debit(
          guildId,
          userId,
          amount,
          options?.ledger ? { ledger: options.ledger } : {},
        ),
      credit: (guildId, userId, amount, options) =>
        ledger.credit(
          guildId,
          userId,
          amount,
          options?.ledger ? { ledger: options.ledger } : {},
        ),
      refund: (guildId, userId, amount, entry) =>
        ledger.refund(guildId, userId, amount, entry),
    },
    EconomyCapabilityVersion,
  );
}
