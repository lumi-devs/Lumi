import type {
  AddonServices,
  ModuleDefinition,
} from "@lumi/module-contracts";

export type {
  AddonServices,
  ModuleShopService,
  ShopPerkDefinition,
  ShopPerkGrantResult,
  ShopPerkPurchase,
} from "@lumi/module-contracts";import {
  hasPermitAccess,
  type PermitInteractionLike,
  permitActorFromInteraction,
} from "@lumi/permits";
import type { z } from "zod";

export interface AddonPermitInteraction extends PermitInteractionLike {
  readonly memberPermissions?: { has(permission: bigint): boolean } | null;
}

export async function hasPermit(
  services: AddonServices,
  interaction: AddonPermitInteraction,
  node: string,
): Promise<boolean> {
  return hasPermitAccess(
    {
      permits: services.permits,
      config: services.config,
      observability: services.observability,
    },
    permitActorFromInteraction(interaction),
    node,
    { memberPermissions: interaction.memberPermissions ?? null },
  );
}

export type AddonDefinition = ModuleDefinition;

export function defineAddon<T extends AddonDefinition>(definition: T): T {
  return definition;
}

export interface AddonConfigDefinition<T> {
  key: string;
  schema: z.ZodType<T>;
}

export interface AddonConfigAccess<T> {
  get(services: AddonServices, guildId: string): Promise<T>;
  save(services: AddonServices, guildId: string, value: T): Promise<void>;
}

export function defineConfig<T>({
  key,
  schema,
}: AddonConfigDefinition<T>): AddonConfigAccess<T> {
  return {
    async get(services, guildId) {
      const raw = await services.config.get(guildId, key);
      const parsed = schema.safeParse(raw ?? {});
      return parsed.success ? parsed.data : schema.parse({});
    },
    async save(services, guildId, value) {
      await services.config.set(guildId, key, schema.parse(value));
    },
  };
}

export interface UserDataDeletion {
  deleted: number;
}

export async function deleteGuildUserData(
  services: AddonServices,
  guildId: string,
  userId: string,
): Promise<UserDataDeletion> {
  const deleted = await services.data.member(guildId, userId).clear();
  return { deleted };
}

export async function deleteUserData(
  services: AddonServices,
  userId: string,
): Promise<UserDataDeletion> {
  const deleted = await services.data.user(userId).clear();
  return { deleted };
}
