---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---

# Testing Patterns

**Analysis Date:** 2026-11-30

## Test Framework

**Runner:**

- Vitest 5.1.2 (`vitest`)
- Config file: `vitest.config.ts`

**Assertion Library:**

- Vitest built-in assertions (`expect`, `vi`)

**Run Commands:**

```bash
# In Nix environment:
nix develop --command bun run test              # Run all tests
nix develop --command bun run test:watch        # Watch mode
nix develop --command bun run test:coverage     # Test coverage
nix develop --command bunx vitest run <path>    # Run a specific test file
```

## Test File Organization

**Location:**

- Colocated for feature modules: `modules/<category>/<module>/tests/*.test.ts`
- Colocated for workspace packages: `packages/<package>/tests/*.test.ts`
- Monorepo cross-cutting and core dispatch tests: `tests/unit/*.test.ts`
- Load and stress tests: `tests/load/*.test.ts`

**Naming:**

- Files follow `*.test.ts` format with kebab-case naming (e.g., `scoped-data.test.ts`, `command-sync.test.ts`, `evaluator.test.ts`).

**Structure:**

```
tests/
├── unit/
│   ├── admin-registry.test.ts
│   ├── command-sync.test.ts
│   ├── scoped-data.test.ts
│   └── tempvc-cache.test.ts
packages/
└── module-kit/
    └── tests/
        ├── data-and-helpers.test.ts
        └── lock.test.ts
modules/
└── utility/reminders/
    └── tests/
        ├── cron.test.ts
        └── duration.test.ts
```

## Test Structure

**Suite Organization:**

```typescript
import { describe, expect, it, vi, beforeEach } from "vitest";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { myModuleHandler } from "../src/handler.js";

describe("Reminders Module", () => {
  let services: ReturnType<typeof createMockModuleServices>;

  beforeEach(() => {
    services = createMockModuleServices();
  });

  it("schedules a valid reminder with correct duration", async () => {
    const result = await myModuleHandler(services, {
      guildId: "123456789012345678",
      userId: "987654321098765432",
      message: "Test reminder",
      duration: "10m",
    });

    expect(result.ok).toBe(true);
    expect(services.helpers.reminders.schedule).toHaveBeenCalledOnce();
  });
});
```

**Patterns:**

- **Arrange-Act-Assert (AAA):** Tests clearly delineate test setup, invocation of the target method, and expectation assertions.
- **Explicit Invalidation & Cleanup:** Temporary files, mocks, and timers are restored in `afterEach` or `afterAll`.

## Mocking

**Framework:**

- Vitest built-in mocking (`vi.fn()`, `vi.spyOn()`, `vi.mock()`).

**Patterns:**

- Use `@lumi/module-kit/testing` for standard in-memory test doubles:
  ```typescript
  import { createMockModuleServices } from "@lumi/module-kit/testing";

  const services = createMockModuleServices({
    overrides: {
      guildId: "111222333444555666",
    },
  });
  ```
- In-memory data store helper (`MockModuleDataHelper`) simulates PostgreSQL `ModuleData` operations without hitting an external database.
- In-memory cache fake simulates Redis L2 operations and invalidation broadcasts.

**What to Mock:**

- Discord Gateway and REST API client calls (`Client`, `Interaction`, `Guild`, `GuildMember`).
- Network requests and external git repositories (`isomorphic-git` / `git` CLI).
- External Lavalink / NodeLink audio nodes.
- High-level timer ticks using fake timers (`vi.useFakeTimers()`).

**What NOT to Mock:**

- Pure domain business logic and utility calculation functions (e.g., leveling XP curves, permission bitwise matching, cron expression parsing).
- Internal Zod schema validation rules.
- Local in-memory caches and data stores when verifying contract adherence.

## Fixtures and Factories

**Test Data:**

- Synthetic Discord interaction fixtures created via helper builders (`tests/unit/prefix-synthetic.test.ts`).
- Standard test Snowflake generator ensuring valid Discord ID formats.

**Location:**

- Shared mock services: `packages/module-kit/src/testing.ts`
- Synthetic interactions: `src/core/syntheticInteraction.ts`

## Coverage

**Requirements:**

- High test coverage across core dispatch, security gates, RBAC permits, and module data stores.
- Zero flaky tests tolerated in CI.

**View Coverage:**

```bash
nix develop --command bun run test:coverage
```

## Test Types

**Unit Tests:**

- Test individual functions, validation schemas, permission evaluators, and cache eviction logic in isolation.
- Fast execution with zero external network or database dependencies.

**Integration Tests:**

- Test interactions between subsystems (e.g., ModuleHost + DAG ModuleLoader + CommandDispatcher).
- Real database integration tests require PostgreSQL and Redis instances; gated on `DATABASE_URL` and `REDIS_URL`.

**E2E Tests:**

- Dashboard SSR route tests with simulated Discord OAuth cookies (`apps/dashboard/tests/`).

## Common Patterns

**Async Testing:**

```typescript
it("handles concurrent state modifications atomically", async () => {
  const store = createMockModuleData();
  const operations = Array.from({ length: 10 }, (_, i) =>
    store.incr("guild-1", "mod", "user-1", "count", 1),
  );

  await Promise.all(operations);
  const finalValue = await store.get("guild-1", "mod", "user-1", "count");
  expect(finalValue).toBe(10);
});
```

**Error Testing:**

```typescript
it("rejects unauthorized actions with descriptive error", async () => {
  await expect(
    handleRestrictedAction(services, { actorPermits: [] }),
  ).rejects.toThrow("Missing required permit: mod.manage");
});
```

---

_Testing analysis: 2026-11-30_
