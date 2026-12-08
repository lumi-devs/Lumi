import { describe, expect, it, vi } from "vitest";
import { PermitRepository } from "../src/repository.js";

const makePrisma = (overrides: Record<string, any> = {}) => {
  const basePermit = {
    findMany: vi.fn(async () => []),
    findFirst: vi.fn(async () => null),
    create: vi.fn(async ({ data }: any) => ({
      id: 1,
      ...data,
      assignments: [],
    })),
    update: vi.fn(async ({ data }: any) => ({ ...data })),
    aggregate: vi.fn(async () => ({ _max: { number: null } })),
    delete: vi.fn(async () => ({})),
  };
  const base: Record<string, any> = {
    permit: basePermit,
    $transaction: vi.fn(async (fn: any) =>
      fn({
        permit: {
          update: vi.fn(async ({ data }: any) => ({ ...data })),
          create: vi.fn(async ({ data }: any) => ({
            id: 1,
            ...data,
            assignments: [],
          })),
        },
      }),
    ),
  };

  // Deep merge permit delegate
  if (overrides.permit) {
    base.permit = { ...basePermit, ...overrides.permit };
  }
  // Shallow merge other properties
  for (const [key, value] of Object.entries(overrides)) {
    if (key !== "permit") {
      base[key] = value;
    }
  }

  return base;
};

describe("PermitRepository.createPermit", () => {
  it("stores every unique node on one permit", async () => {
    const prisma = makePrisma();
    const repo = new PermitRepository(prisma as any, {} as any);

    const permit = await repo.createPermit({
      guildId: "guild",
      name: "Staff",
      nodes: ["mod.ban", "mod.kick", "mod.ban"],
      polarity: "Grant",
      position: 0,
    });

    expect(prisma.permit.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        number: 3,
        nodes: ["mod.ban", "mod.kick"],
      }),
      include: { assignments: true },
    });
    expect(permit.nodes).toEqual(["mod.ban", "mod.kick"]);
    expect(permit.number).toBe(3);
  });

  it("allocates the smallest free custom number", async () => {
    const prisma = makePrisma({
      permit: {
        findMany: vi.fn(async () => [
          { number: 3 },
          { number: 4 },
          { number: 6 },
        ]),
      },
    });
    const repo = new PermitRepository(prisma as any, {} as any);

    const permit = await repo.createPermit({
      guildId: "guild",
      name: "Staff",
      nodes: ["mod.ban"],
      polarity: "Grant",
      position: 0,
    });

    expect(prisma.permit.findMany).toHaveBeenCalledWith({
      where: { guildId: "guild" },
      select: { number: true },
      orderBy: { number: "asc" },
    });
    expect(permit.number).toBe(5);
  });

  it("keeps an explicit number without allocating", async () => {
    const prisma = makePrisma();
    const repo = new PermitRepository(prisma as any, {} as any);

    const permit = await repo.createPermit({
      guildId: "guild",
      name: "Imported",
      number: 7,
      nodes: ["mod.ban"],
      polarity: "Grant",
      position: 0,
    });

    expect(prisma.permit.findMany).not.toHaveBeenCalled();
    expect(permit.number).toBe(7);
  });

  it("retries after a per-guild number conflict", async () => {
    const prisma = makePrisma({
      permit: {
        create: vi
          .fn()
          .mockRejectedValueOnce({
            code: "P2002",
            meta: { target: ["guild_id", "number"] },
          })
          .mockImplementationOnce(async ({ data }: any) => ({
            id: 1,
            ...data,
            assignments: [],
          })),
      },
    });
    const repo = new PermitRepository(prisma as any, {} as any);

    const permit = await repo.createPermit({
      guildId: "guild",
      name: "Staff",
      nodes: ["mod.ban"],
      polarity: "Grant",
      position: 0,
    });

    expect(prisma.permit.create).toHaveBeenCalledTimes(2);
    expect(permit.number).toBe(3);
  });

  it("rejects a permit without nodes", async () => {
    const prisma = makePrisma();
    const repo = new PermitRepository(prisma as any, {} as any);

    await expect(
      repo.createPermit({
        guildId: "guild",
        name: "Staff",
        nodes: [],
        polarity: "Grant",
        position: 0,
      }),
    ).rejects.toThrow("A permit needs at least one node.");
    expect(prisma.permit.create).not.toHaveBeenCalled();
  });
});

describe("PermitRepository.movePermit", () => {
  it("refuses to move a built-in permit", async () => {
    const prisma = makePrisma({
      permit: {
        findFirst: vi.fn(async () => ({
          id: 1,
          guildId: "guild",
          builtin: true,
          position: 0,
        })),
      },
    });
    const repo = new PermitRepository(prisma as any, {} as any);

    await expect(repo.movePermit("guild", 1, "up")).resolves.toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not swap a custom permit with a built-in permit", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        id: 2,
        guildId: "guild",
        builtin: false,
        position: 2,
      })
      .mockResolvedValueOnce(null);
    const prisma = makePrisma({
      permit: { findFirst },
    });
    const repo = new PermitRepository(prisma as any, {} as any);

    await expect(repo.movePermit("guild", 2, "up")).resolves.toBe(false);
    expect(findFirst.mock.calls[1]![0].where.builtin).toBe(false);
  });

  it("swaps two custom permits", async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        id: 2,
        guildId: "guild",
        builtin: false,
        position: 2,
      })
      .mockResolvedValueOnce({
        id: 3,
        guildId: "guild",
        builtin: false,
        position: 3,
      });
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const prisma = makePrisma({
      permit: {
        findFirst,
        updateMany,
      },
      $transaction: vi.fn(async (fn: any) => fn({ permit: { updateMany } })),
    });
    const repo = new PermitRepository(prisma as any, {} as any);

    await expect(repo.movePermit("guild", 2, "down")).resolves.toBe(true);
    expect(updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 2, guildId: "guild" },
      data: { position: 3 },
    });
    expect(updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 3, guildId: "guild" },
      data: { position: 2 },
    });
  });
});

describe("PermitRepository.seedBuiltinPermits", () => {
  it("renumbers existing built-ins before creating missing ones", async () => {
    const findMany = vi.fn(async () => [
      { id: 5, name: "Extra Owner", number: 1 },
      { id: 6, name: "Trusted Admin", number: 2 },
    ]);
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const create = vi.fn(async ({ data }: any) => ({
      id: 7,
      ...data,
      assignments: [],
    }));
    const prisma = makePrisma({
      permit: { findMany, updateMany, create },
      $transaction: vi.fn(async (fn: any) =>
        fn({ permit: { updateMany, create } }),
      ),
    });
    const repo = new PermitRepository(prisma as any, {} as any);

    await repo.seedBuiltinPermits("guild");

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
  });

  it("creates missing built-in permits", async () => {
    const findMany = vi.fn(async () => []);
    const create = vi.fn(async ({ data }: any) => ({
      id: 7,
      ...data,
      assignments: [],
    }));
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const prisma = makePrisma({
      permit: { findMany, create, updateMany },
      $transaction: vi.fn(async (fn: any) => fn({ permit: { create } })),
    });
    const repo = new PermitRepository(prisma as any, {} as any);

    await repo.seedBuiltinPermits("guild");

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Extra Owner",
          number: 1,
          builtin: true,
        }),
      }),
    );
    expect(create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Trusted Admin",
          number: 2,
          builtin: true,
          whitelistScopes: [],
        }),
      }),
    );
  });
});

describe("PermitRepository.hasWhitelistScope", () => {
  const makeRepo = () =>
    new PermitRepository({} as any, { get: vi.fn(async () => null) } as any);

  it("accepts a matching grant scope", async () => {
    const repo = makeRepo();
    vi.spyOn(repo, "getPermitChain").mockResolvedValue({
      tiers: [
        {
          custom: {
            grant: ["admin.*"],
            deny: [],
            scopes: ["security.antinuke"],
            denyScopes: [],
          },
        },
      ],
      isQuarantined: false,
    });

    await expect(
      repo.hasWhitelistScope(
        { guildId: "guild", userId: "user", memberPermissions: null },
        "security.antinuke",
      ),
    ).resolves.toBe(true);
  });

  it("covers every security scope with security.total", async () => {
    const repo = makeRepo();
    vi.spyOn(repo, "getPermitChain").mockResolvedValue({
      tiers: [
        {
          custom: {
            grant: ["*"],
            deny: [],
            scopes: ["security.total"],
            denyScopes: [],
          },
        },
      ],
      isQuarantined: false,
    });

    await expect(
      repo.hasWhitelistScope(
        { guildId: "guild", userId: "user", memberPermissions: null },
        "security.automod",
      ),
    ).resolves.toBe(true);
  });

  it("lets a deny scope win inside the first tier", async () => {
    const repo = makeRepo();
    vi.spyOn(repo, "getPermitChain").mockResolvedValue({
      tiers: [
        {
          custom: {
            grant: ["*"],
            deny: [],
            scopes: ["security.antinuke"],
            denyScopes: ["security.antinuke"],
          },
        },
      ],
      isQuarantined: false,
    });

    await expect(
      repo.hasWhitelistScope(
        { guildId: "guild", userId: "user", memberPermissions: null },
        "security.antinuke",
      ),
    ).resolves.toBe(false);
  });

  it("ignores whitelist scopes while quarantined", async () => {
    const repo = makeRepo();
    vi.spyOn(repo, "getPermitChain").mockResolvedValue({
      tiers: [
        {
          custom: {
            grant: ["*"],
            deny: [],
            scopes: ["security.total"],
            denyScopes: [],
          },
        },
      ],
      isQuarantined: true,
    });

    await expect(
      repo.hasWhitelistScope(
        { guildId: "guild", userId: "user", memberPermissions: null },
        "security.antinuke",
      ),
    ).resolves.toBe(false);
  });
});

describe("PermitRepository guild scoping", () => {
  const makeScopedPrisma = () => {
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const deleteMany = vi.fn(async () => ({ count: 0 }));
    const assignmentDeleteMany = vi.fn(async () => ({ count: 0 }));
    const assignmentCreate = vi.fn(async ({ data }: any) => data);
    const findFirst = vi.fn(
      async ({ where }: any) =>
        where.guildId === "guild-a"
          ? {
              builtin: false,
              nodes: ["mod.ban"],
              whitelistScopes: [],
            }
          : null,
    );
    return {
      findFirst,
      updateMany,
      deleteMany,
      assignmentDeleteMany,
      assignmentCreate,
      prisma: makePrisma({
        permit: {
          findFirst,
          updateMany,
          deleteMany,
        },
        permitAssignment: {
          deleteMany: assignmentDeleteMany,
          create: assignmentCreate,
        },
      }),
    };
  };

  it("refuses to update a permit owned by another guild", async () => {
    const scoped = makeScopedPrisma();
    const repo = new PermitRepository(scoped.prisma as any, {} as any);

    await expect(
      repo.updatePermit("guild-b", 1, { name: "Hijacked" }),
    ).resolves.toBeNull();
    expect(scoped.updateMany).not.toHaveBeenCalled();
    expect(scoped.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 1, guildId: "guild-b" } }),
    );
  });

  it("refuses to delete a permit owned by another guild", async () => {
    const scoped = makeScopedPrisma();
    const repo = new PermitRepository(scoped.prisma as any, {} as any);

    await expect(repo.deletePermit("guild-b", 1)).resolves.toBe(false);
    expect(scoped.deleteMany).toHaveBeenCalledWith({
      where: { id: 1, guildId: "guild-b", builtin: false },
    });
  });

  it("refuses to assign a permit owned by another guild", async () => {
    const scoped = makeScopedPrisma();
    const repo = new PermitRepository(scoped.prisma as any, {} as any);

    await expect(
      repo.assignPermit("guild-b", 1, "USER", "target", "actor"),
    ).rejects.toThrow("Permit not found");
    expect(scoped.assignmentCreate).not.toHaveBeenCalled();
  });

  it("scopes unassign by guild", async () => {
    const scoped = makeScopedPrisma();
    const repo = new PermitRepository(scoped.prisma as any, {} as any);

    await expect(
      repo.unassignPermit("guild-b", 1, "USER", "target"),
    ).resolves.toBe(false);
    expect(scoped.assignmentDeleteMany).toHaveBeenCalledWith({
      where: {
        permitId: 1,
        guildId: "guild-b",
        targetType: "USER",
        targetId: "target",
      },
    });
  });
});

describe("PermitRepository privileged permits", () => {
  const makeRepo = () =>
    new PermitRepository(
      makePrisma({
        permit: {
          create: vi.fn(async ({ data }: any) => ({
            id: 1,
            ...data,
            assignments: [],
          })),
          findFirst: vi.fn(async () => ({
            builtin: false,
            nodes: ["mod.ban"],
            whitelistScopes: [],
          })),
          updateMany: vi.fn(async () => ({ count: 1 })),
        },
        permitAssignment: { create: vi.fn(async ({ data }: any) => data) },
      }) as any,
      {} as any,
    );

  const base = {
    guildId: "guild",
    name: "Staff",
    polarity: "Grant" as const,
    position: 0,
  };

  it("rejects the wildcard node without bot-owner privilege", async () => {
    await expect(
      makeRepo().createPermit({ ...base, nodes: ["*"] }),
    ).rejects.toThrow("Only bot owners");
  });

  it("rejects security whitelist scopes without bot-owner privilege", async () => {
    await expect(
      makeRepo().createPermit({
        ...base,
        nodes: ["admin.*"],
        whitelistScopes: ["security.total"],
      }),
    ).rejects.toThrow("Only bot owners");
  });

  it("rejects unknown whitelist scopes", async () => {
    await expect(
      makeRepo().createPermit({
        ...base,
        nodes: ["admin.*"],
        whitelistScopes: ["security.everything"],
        privileged: true,
      }),
    ).rejects.toThrow("not a known whitelist scope");
  });

  it("accepts privileged creation", async () => {
    await expect(
      makeRepo().createPermit({
        ...base,
        nodes: ["*"],
        whitelistScopes: ["security.total"],
        privileged: true,
      }),
    ).resolves.toMatchObject({ nodes: ["*"] });
  });

  it("rejects escalating an existing permit to the wildcard", async () => {
    const repo = makeRepo();
    await expect(
      repo.updatePermit("guild", 1, { nodes: ["*"] }),
    ).rejects.toThrow("Only bot owners");
  });

  it("rejects assigning a privileged permit without bot-owner privilege", async () => {
    const repo = new PermitRepository(
      makePrisma({
        permit: {
          findFirst: vi.fn(async () => ({
            builtin: false,
            nodes: ["*"],
            whitelistScopes: [],
          })),
        },
        permitAssignment: { create: vi.fn(async ({ data }: any) => data) },
      }) as any,
      {} as any,
    );
    await expect(
      repo.assignPermit("guild", 1, "USER", "target", "actor"),
    ).rejects.toThrow("Only bot owners");
  });
});

describe("PermitRepository permit cache", () => {
  function fakeCache() {
    const stores = new Map<string, unknown>();
    const deletes: string[] = [];
    return {
      deletes,
      getOrLoad: vi.fn(async (key: string, _ttl: number, loader: any) => {
        if (stores.has(key)) return stores.get(key);
        const value = await loader();
        stores.set(key, value);
        return value;
      }),
      delete: vi.fn(async (...keys: string[]) => {
        deletes.push(...keys);
        for (const key of keys) stores.delete(key);
      }),
    };
  }

  it("loads a guild's permit chain once for repeated checks", async () => {
    const findMany = vi.fn(async () => []);
    const repo = new PermitRepository(
      makePrisma({ permit: { findMany } }) as any,
      { get: vi.fn(async () => null) } as any,
      fakeCache() as any,
    );

    await repo.getPermitChain("guild", "user", [
      { targetType: "USER", targetId: "user" },
    ]);
    await repo.getPermitChain("guild", "user", [
      { targetType: "USER", targetId: "user" },
    ]);

    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("keys the cache per guild", async () => {
    const findMany = vi.fn(async () => []);
    const repo = new PermitRepository(
      makePrisma({ permit: { findMany } }) as any,
      { get: vi.fn(async () => null) } as any,
      fakeCache() as any,
    );

    await repo.getPermitChain("guild-a", "user", [
      { targetType: "USER", targetId: "user" },
    ]);
    await repo.getPermitChain("guild-b", "user", [
      { targetType: "USER", targetId: "user" },
    ]);

    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it("invalidates the exact guild key on mutation", async () => {
    const cache = fakeCache();
    const repo = new PermitRepository(
      makePrisma({
        permit: {
          findMany: vi.fn(async () => []),
          deleteMany: vi.fn(async () => ({ count: 1 })),
        },
      }) as any,
      { get: vi.fn(async () => null) } as any,
      cache as any,
    );

    await repo.getPermitChain("guild", "user", [
      { targetType: "USER", targetId: "user" },
    ]);
    await repo.deletePermit("guild", 1);

    expect(cache.delete).toHaveBeenCalledWith("guild:guild");
    expect(cache.deletes).toEqual(["guild:guild"]);
  });
});
