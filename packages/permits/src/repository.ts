import { createKeys, type Redis } from "@lumi/redis";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  BuiltinPermits,
  isWhitelistScope,
  MinCustomPermitNumber,
  matchesWhitelistScope,
  requiresBotOwner,
} from "./constants.js";
import {
  buildPermitChain,
  evaluatePermit,
  evaluatePermitWithChain,
  isPermitValid,
  matchesConditions,
} from "./evaluator.js";
import {
  isPermitNumberConflict,
  isUniqueConstraintError,
  nextCustomPermitNumber,
} from "./numbering.js";
import type {
  EvaluatedPermit,
  EvaluatePermitOptions,
  PermitAssignment,
  PermitChainResult,
  PermitChainTarget,
  PermitConditions,
  PermitTargetType,
  PermitWithAssignments,
  Polarity,
} from "./types.js";

export interface PermitUpdate {
  readonly name?: string;
  readonly nodes?: readonly string[];
  readonly polarity?: Polarity;
  readonly schedule?: string | null;
  readonly timezone?: string | null;
  readonly expiresAt?: Date | null;
  readonly conditions?: Prisma.InputJsonValue | null;
  readonly whitelistScopes?: readonly string[];
}

export interface PrivilegedOptions {
  readonly privileged?: boolean;
}

export interface PermitChainCache {
  getOrLoad<V>(
    key: string,
    ttlMs: number,
    loader: () => Promise<V | null>,
  ): Promise<V | null>;
  delete(...keys: string[]): Promise<void>;
}

interface CachedAssignment {
  readonly targetType: PermitTargetType;
  readonly targetId: string;
  readonly expiresAtMs: number | null;
}

interface CachedPermit {
  readonly nodes: string[];
  readonly polarity: Polarity;
  readonly expiresAtMs: number | null;
  readonly schedule: unknown;
  readonly timezone: string | null;
  readonly conditions: unknown;
  readonly whitelistScopes: string[];
  readonly assignments: CachedAssignment[];
}

const keys = createKeys();
const PermitCacheTtlMs = 60_000;

function cacheKey(guildId: string): string {
  return `guild:${guildId}`;
}

function isQuarantinedValue(value: string | null): boolean {
  return value !== null && value !== "0";
}

function targetKey(target: PermitChainTarget): string {
  return `${target.targetType}:${target.targetId}`;
}

function uniqueValues(nodes: readonly string[]): string[] {
  return Array.from(
    new Set(nodes.map((node) => node.trim()).filter(Boolean)),
  );
}

function toCachedPermit(row: {
  nodes: string[];
  polarity: Polarity;
  expiresAt: Date | null;
  schedule: unknown;
  timezone: string | null;
  conditions: unknown;
  whitelistScopes: string[];
  assignments: {
    targetType: PermitTargetType;
    targetId: string;
    expiresAt: Date | null;
  }[];
}): CachedPermit {
  return {
    nodes: row.nodes,
    polarity: row.polarity,
    expiresAtMs: row.expiresAt === null ? null : row.expiresAt.getTime(),
    schedule: row.schedule,
    timezone: row.timezone,
    conditions: row.conditions,
    whitelistScopes: row.whitelistScopes,
    assignments: row.assignments.map((assignment) => ({
      targetType: assignment.targetType,
      targetId: assignment.targetId,
      expiresAtMs:
        assignment.expiresAt === null ? null : assignment.expiresAt.getTime(),
    })),
  };
}

export class PermitRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly redis: Redis,
    private readonly cache?: PermitChainCache,
  ) {}

  async listPermits(guildId: string): Promise<PermitWithAssignments[]> {
    return this.prisma.permit.findMany({
      where: { guildId },
      orderBy: { position: "asc" },
      include: { assignments: true },
    });
  }

  async getPermit(
    guildId: string,
    permitId: number,
  ): Promise<PermitWithAssignments | null> {
    return this.prisma.permit.findFirst({
      where: { id: permitId, guildId },
      include: { assignments: true },
    });
  }

  async createPermit(
    data: {
      guildId: string;
      name: string;
      nodes: readonly string[];
      polarity: Polarity;
      position: number;
      number?: number;
      builtin?: boolean;
      expiresAt?: Date | null;
      schedule?: Prisma.InputJsonValue | null;
      timezone?: string | null;
      conditions?: Prisma.InputJsonValue | null;
      whitelistScopes?: readonly string[];
    } & PrivilegedOptions,
  ): Promise<PermitWithAssignments> {
    const nodes = uniqueValues(data.nodes);
    if (nodes.length === 0) {
      throw new Error("A permit needs at least one node.");
    }
    const whitelistScopes = uniqueValues(data.whitelistScopes ?? []);
    assertPrivileged({ nodes, whitelistScopes }, data.privileged);

    const payload = {
      guildId: data.guildId,
      name: data.name,
      nodes,
      polarity: data.polarity,
      position: data.position,
      builtin: data.builtin ?? false,
      expiresAt: data.expiresAt ?? null,
      schedule: data.schedule ?? Prisma.DbNull,
      timezone: data.timezone ?? null,
      conditions: data.conditions ?? Prisma.DbNull,
      whitelistScopes,
    };
    if (data.builtin && data.number === undefined) {
      throw new Error("Built-in permits require a fixed number.");
    }
    try {
      if (data.number !== undefined) {
        return await this.prisma.permit.create({
          data: { ...payload, number: data.number },
          include: { assignments: true },
        });
      }
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const number = await nextCustomPermitNumber(this.prisma, data.guildId);
        try {
          return await this.prisma.permit.create({
            data: { ...payload, number },
            include: { assignments: true },
          });
        } catch (error) {
          if (!isPermitNumberConflict(error)) throw error;
        }
      }
      throw new Error("Could not allocate a permit number.");
    } finally {
      await this.invalidate(data.guildId);
    }
  }

  async updatePermit(
    guildId: string,
    permitId: number,
    data: PermitUpdate & PrivilegedOptions,
  ): Promise<PermitWithAssignments | null> {
    const existing = await this.prisma.permit.findFirst({
      where: { id: permitId, guildId },
      select: { builtin: true, nodes: true, whitelistScopes: true },
    });
    if (!existing || existing.builtin) return null;

    const update: Prisma.PermitUpdateManyMutationInput = {};
    if (data.name !== undefined) update.name = data.name;
    let nextNodes = existing.nodes;
    if (data.nodes !== undefined) {
      nextNodes = uniqueValues(data.nodes);
      if (nextNodes.length === 0) {
        throw new Error("A permit needs at least one node.");
      }
      update.nodes = nextNodes;
    }
    let nextScopes = existing.whitelistScopes;
    if (data.whitelistScopes !== undefined) {
      nextScopes = uniqueValues(data.whitelistScopes);
      update.whitelistScopes = nextScopes;
    }
    assertPrivileged(
      { nodes: nextNodes, whitelistScopes: nextScopes },
      data.privileged,
    );
    if (data.polarity !== undefined) update.polarity = data.polarity;
    if (data.schedule !== undefined) {
      update.schedule = data.schedule === null ? Prisma.DbNull : data.schedule;
    }
    if (data.timezone !== undefined) update.timezone = data.timezone;
    if (data.expiresAt !== undefined) update.expiresAt = data.expiresAt;
    if (data.conditions !== undefined) {
      update.conditions =
        data.conditions === null ? Prisma.DbNull : data.conditions;
    }

    try {
      const result = await this.prisma.permit.updateMany({
        where: { id: permitId, guildId, builtin: false },
        data: update,
      });
      if (result.count === 0) return null;
      return await this.getPermit(guildId, permitId);
    } finally {
      await this.invalidate(guildId);
    }
  }

  async deletePermit(guildId: string, permitId: number): Promise<boolean> {
    try {
      const result = await this.prisma.permit.deleteMany({
        where: { id: permitId, guildId, builtin: false },
      });
      return result.count > 0;
    } finally {
      await this.invalidate(guildId);
    }
  }

  async movePermit(
    guildId: string,
    permitId: number,
    direction: "up" | "down",
  ): Promise<boolean> {
    const permit = await this.prisma.permit.findFirst({
      where: { id: permitId, guildId },
    });
    if (!permit || permit.builtin) return false;

    const adjacent = await this.prisma.permit.findFirst({
      where: {
        guildId,
        builtin: false,
        position:
          direction === "up"
            ? { lt: permit.position }
            : { gt: permit.position },
      },
      orderBy: { position: direction === "up" ? "desc" : "asc" },
    });

    if (!adjacent) return false;

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.permit.updateMany({
          where: { id: permitId, guildId },
          data: { position: adjacent.position },
        });
        await tx.permit.updateMany({
          where: { id: adjacent.id, guildId },
          data: { position: permit.position },
        });
      });
    } finally {
      await this.invalidate(guildId);
    }

    return true;
  }

  async assignPermit(
    guildId: string,
    permitId: number,
    targetType: PermitTargetType,
    targetId: string,
    grantedBy: string,
    expiresAt?: Date | null,
    options: PrivilegedOptions = {},
  ): Promise<PermitAssignment> {
    const permit = await this.prisma.permit.findFirst({
      where: { id: permitId, guildId },
      select: { builtin: true, nodes: true, whitelistScopes: true },
    });
    if (!permit) throw new Error("Permit not found");
    if (permit.builtin && targetType !== "USER") {
      throw new Error("Built-in permits only accept user assignments.");
    }
    assertPrivileged(permit, options.privileged);

    try {
      return await this.prisma.permitAssignment.create({
        data: {
          permitId,
          guildId,
          targetType,
          targetId,
          grantedBy,
          expiresAt: expiresAt ?? null,
        },
      });
    } finally {
      await this.invalidate(guildId);
    }
  }

  async unassignPermit(
    guildId: string,
    permitId: number,
    targetType: PermitTargetType,
    targetId: string,
  ): Promise<boolean> {
    try {
      const result = await this.prisma.permitAssignment.deleteMany({
        where: { permitId, guildId, targetType, targetId },
      });
      return result.count > 0;
    } finally {
      await this.invalidate(guildId);
    }
  }

  async getPermitChain(
    guildId: string,
    userId: string,
    chain: readonly PermitChainTarget[],
  ): Promise<PermitChainResult> {
    const at = new Date();
    const atMs = at.getTime();
    const [permits, quarantineValue] = await Promise.all([
      this.loadGuildPermits(guildId),
      this.redis.get(keys.quarantine(guildId, userId)),
    ]);

    const isQuarantined = isQuarantinedValue(quarantineValue);

    let channelId: string | undefined;
    const roleIds: string[] = [];
    for (const target of chain) {
      if (target.targetType === "CHANNEL") channelId = target.targetId;
      else if (target.targetType === "ROLE") roleIds.push(target.targetId);
    }

    const conditionContext = { roleIds, channelId, at };

    const buckets = new Map<
      string,
      {
        grant: string[];
        deny: string[];
        scopes: string[];
        denyScopes: string[];
      }
    >();
    for (const target of chain) {
      buckets.set(targetKey(target), {
        grant: [],
        deny: [],
        scopes: [],
        denyScopes: [],
      });
    }

    for (const permit of permits) {
      if (
        !isPermitValid(
          {
            expiresAt:
              permit.expiresAtMs === null ? null : new Date(permit.expiresAtMs),
            schedule: permit.schedule,
            timezone: permit.timezone,
          },
          at,
        )
      ) {
        continue;
      }
      if (permit.conditions !== null) {
        if (
          typeof permit.conditions !== "object" ||
          Array.isArray(permit.conditions)
        ) {
          continue;
        }
        if (
          !matchesConditions(
            permit.conditions as PermitConditions,
            conditionContext,
            permit.timezone ?? undefined,
          )
        ) {
          continue;
        }
      }

      for (const assignment of permit.assignments) {
        if (assignment.expiresAtMs !== null && assignment.expiresAtMs < atMs) {
          continue;
        }
        const bucket = buckets.get(
          targetKey({
            targetType: assignment.targetType,
            targetId: assignment.targetId,
          }),
        );
        if (!bucket) continue;
        if (permit.polarity === "Grant") {
          bucket.grant.push(...permit.nodes);
          bucket.scopes.push(...permit.whitelistScopes);
        } else {
          bucket.deny.push(...permit.nodes);
          bucket.denyScopes.push(...permit.whitelistScopes);
        }
      }
    }

    return {
      tiers: chain.map((target) => ({
        custom: buckets.get(targetKey(target)) ?? {
          grant: [],
          deny: [],
          scopes: [],
          denyScopes: [],
        },
      })),
      isQuarantined,
    };
  }

  async hasWhitelistScope(
    options: Omit<EvaluatePermitOptions, "permitNode">,
    scope: string,
  ): Promise<boolean> {
    const chainResult = await this.getPermitChain(
      options.guildId,
      options.userId,
      buildPermitChain(
        options.userId,
        options.channelId,
        options.roleIds ?? [],
      ),
    );
    if (chainResult.isQuarantined) return false;
    for (const tier of chainResult.tiers) {
      if (
        (tier.custom.denyScopes ?? []).some((granted) =>
          matchesWhitelistScope(granted, scope),
        )
      ) {
        return false;
      }
      if (
        (tier.custom.scopes ?? []).some((granted) =>
          matchesWhitelistScope(granted, scope),
        )
      ) {
        return true;
      }
    }
    return false;
  }

  async explainPermit(
    options: EvaluatePermitOptions,
  ): Promise<EvaluatedPermit> {
    return evaluatePermit(options, { db: { permits: this } });
  }

  async explainPermitNodes(
    options: Omit<EvaluatePermitOptions, "permitNode">,
    nodes: readonly string[],
  ): Promise<Map<string, EvaluatedPermit>> {
    const results = new Map<string, EvaluatedPermit>();
    if (nodes.length === 0) return results;

    const chainResult = await this.getPermitChain(
      options.guildId,
      options.userId,
      buildPermitChain(
        options.userId,
        options.channelId,
        options.roleIds ?? [],
      ),
    );

    for (const node of nodes) {
      results.set(
        node,
        evaluatePermitWithChain({ ...options, permitNode: node }, chainResult),
      );
    }

    return results;
  }

  async seedBuiltinPermits(guildId: string): Promise<void> {
    const permits = await this.prisma.permit.findMany({
      where: { guildId },
      select: { id: true, name: true, number: true },
    });
    const byName = new Map(permits.map((permit) => [permit.name, permit]));
    const desiredByName = new Map(
      BuiltinPermits.map((permit) => [permit.name, permit]),
    );

    const reservedNumbers = new Set(BuiltinPermits.map((b) => b.number));
    let nextFreeNumber =
      Math.max(
        MinCustomPermitNumber - 1,
        ...permits.map((permit) => permit.number),
      ) + 1;

    const moves = permits.flatMap((permit) => {
      const desired = desiredByName.get(permit.name);
      if (desired) {
        return desired.number === permit.number
          ? []
          : [{ id: permit.id, number: desired.number }];
      }
      if (reservedNumbers.has(permit.number)) {
        const number = nextFreeNumber++;
        return [{ id: permit.id, number }];
      }
      return [];
    });

    try {
      if (moves.length > 0) {
        await this.prisma.$transaction(async (tx) => {
          for (const move of moves) {
            await tx.permit.updateMany({
              where: { id: move.id, guildId },
              data: { number: -move.id },
            });
          }
          for (const move of moves) {
            await tx.permit.updateMany({
              where: { id: move.id, guildId },
              data: { number: move.number },
            });
          }
        });
      }

      for (const builtin of BuiltinPermits) {
        const existing = byName.get(builtin.name);
        if (existing !== undefined) {
          await this.prisma.permit.updateMany({
            where: { id: existing.id, guildId },
            data: {
              builtin: true,
              whitelistScopes: [...builtin.whitelistScopes],
            },
          });
          continue;
        }
        try {
          await this.createPermit({
            guildId,
            name: builtin.name,
            nodes: [...builtin.nodes],
            polarity: "Grant",
            position: builtin.position,
            number: builtin.number,
            builtin: true,
            whitelistScopes: [...builtin.whitelistScopes],
            privileged: true,
          });
        } catch (error) {
          if (!isUniqueConstraintError(error)) {
            throw error;
          }
        }
      }
    } finally {
      await this.invalidate(guildId);
    }
  }

  private async loadGuildPermits(guildId: string): Promise<CachedPermit[]> {
    const load = (): Promise<CachedPermit[]> => this.fetchGuildPermits(guildId);
    const cached = this.cache
      ? await this.cache.getOrLoad(cacheKey(guildId), PermitCacheTtlMs, load)
      : await load();
    return cached ?? [];
  }

  private async fetchGuildPermits(guildId: string): Promise<CachedPermit[]> {
    const rows = await this.prisma.permit.findMany({
      where: { guildId },
      select: {
        nodes: true,
        polarity: true,
        expiresAt: true,
        schedule: true,
        timezone: true,
        conditions: true,
        whitelistScopes: true,
        assignments: {
          select: { targetType: true, targetId: true, expiresAt: true },
        },
      },
      orderBy: { position: "asc" },
    });
    return rows.map(toCachedPermit);
  }

  private async invalidate(guildId: string): Promise<void> {
    await this.cache?.delete(cacheKey(guildId));
  }
}

function assertPrivileged(
  permit: { nodes: readonly string[]; whitelistScopes: readonly string[] },
  privileged: boolean | undefined,
): void {
  const unknownScope = permit.whitelistScopes.find(
    (scope) => !isWhitelistScope(scope),
  );
  if (unknownScope !== undefined) {
    throw new Error(`\`${unknownScope}\` is not a known whitelist scope.`);
  }
  if (requiresBotOwner(permit) && privileged !== true) {
    throw new Error(
      "Only bot owners can grant the `*` node or security whitelist scopes.",
    );
  }
}
