# Writing a first-party module

A module is a directory with a `manifest.json` and an entry file whose default export is a
`defineModule()` definition. The core discovers it, validates it, and loads it on demand; nothing is
imported by the core at build time and there is no registry to edit.

First-party modules live in `modules/<category>/<name>/`. Third-party add-ons use the same module
contracts from `data/addons/<name>/`; they differ in trust, origin, and the service projection, which
strips the database repositories. See [addon.md](./addon.md).

The source of truth for every type in this page is
[`packages/module-contracts/src/types.ts`](../../packages/module-contracts/src/types.ts), re-exported
through [`packages/module-kit/src/index.ts`](../../packages/module-kit/src/index.ts). If they disagree
with this page, the code wins.

---

## 1. Directory layout

```text
modules/utility/my-module/
├── manifest.json        required: discovery metadata and dashboard config fields
├── index.ts             required: default export from defineModule()
├── config.ts            optional: Zod schema and config reader
├── commands/            optional: one file per command
├── components/          optional: button, select, and modal handlers
└── tests/               optional: *.test.ts picked up by Vitest
```

Bundled discovery walks `modules/` up to four levels deep, so `modules/<category>/<name>/` and
`modules/<category>/<group>/<name>/` both work. Directories starting with `.`, `node_modules`, and
`data` are skipped. Two manifests with the same `name` are a discovery error: the later copy is logged
and skipped, so the first one discovered is the one that loads.

Interactive admin surfaces are ordinary `components` handlers with a `customIdPrefix` or
`customIdPattern`. They live in the module directory and are registered when the module attaches; the
`/lumi` hub only routes to them.

The entry file must be inside the module directory, must end in `.js`, `.ts`, `.jsx`, `.tsx`,
`.mjs`, `.cjs`, `.mts`, or `.cts`, and must be relative (`index.ts`, `src/index.ts`). Absolute paths
and `..` are rejected.

---

## 2. `manifest.json`

The manifest is validated by `ModuleManifestSchema`
([`packages/module-runtime/src/manifest.ts`](../../packages/module-runtime/src/manifest.ts)) with
`.strict()`, so an unknown key fails the load instead of being ignored.

```json
{
  "apiVersion": 3,
  "name": "my-module",
  "displayName": "My Module",
  "emoji": "🧩",
  "description": "One sentence about what this module does.",
  "version": "1.0.0",
  "category": "Utility",
  "entry": "index.ts",
  "configKey": "my-module",
  "minBotVersion": ">=2.0.0",
  "maxBotVersion": "<3.0.0",
  "endUserDataStatement": "Stores per-guild settings in module data.",
  "dependencies": {},
  "requirements": [],
  "conflicts": [],
  "capabilities": [],
  "configFields": []
}
```

| Field                             | Rule                                                                                                                                                                               |
| :-------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apiVersion`                      | Must be the literal `3`.                                                                                                                                                           |
| `name`                            | `^[a-z][a-z0-9-]*$`, at most 64 characters, equal to the directory name for add-ons.                                                                                               |
| `displayName`                     | 1 to 50 characters.                                                                                                                                                                |
| `emoji`                           | 1 to 10 characters.                                                                                                                                                                |
| `description`                     | 1 to 200 characters. Shown in `/lumi` and the dashboard.                                                                                                                           |
| `version`                         | `\d+\.\d+\.\d+` with an optional `-prerelease` or `+build` suffix.                                                                                                                 |
| `category`                        | Optional, at most 32 characters. Grouping label only.                                                                                                                              |
| `entry`                           | Relative script path inside the module directory.                                                                                                                                  |
| `configKey`                       | Optional key used by the dashboard when it stores this module's config.                                                                                                            |
| `minBotVersion` / `maxBotVersion` | Optional semver ranges, enforced against the bot's own version (read from the root `package.json`). The loader refuses to start without a version, so a range is never decorative. |
| `defaultEnabled`                  | Optional. Set `false` to make the module opt-in for new guilds. Security modules use this.                                                                                         |
| `endUserDataStatement`            | Optional, at most 1000 characters. Required reading for `dataLifecycle`.                                                                                                           |
| `dependencies`                    | Map of module name to semver range; resolved by the topological loader.                                                                                                            |
| `requirements`                    | npm specs for add-ons. Always `[]` for first-party modules, which use the workspace.                                                                                               |
| `conflicts`                       | Module names that may not be loaded at the same time (checked in both directions).                                                                                                 |
| `configFields`                    | Dashboard form definition. Every field is rendered by the dashboard; the module still parses the stored JSON itself.                                                               |

`configFields` entries accept `key`, `label`, `type`, `description`, `required`, `default`,
`choices`, `channelTypes`, `category`, `min`, `max`, and `integer`. `type` is one of `boolean`,
`number`, `string`, `channel`, `role`, `multi-channel`, `multi-role`, `json`, `select`,
`multi-string`, `escalation`.

---

## 3. `defineModule()`

```ts
import { defineModule, type ModuleDefinition } from "@lumi/module-kit";

const definition: ModuleDefinition = defineModule({
  name: "my-module",
  displayName: "My Module",
  emoji: "🧩",
  description: "One sentence about what this module does.",
  version: "1.0.0",
  config: null,
  commands: [],
  listeners: [],
  tasks: [],
  async onLoad(services) {
    return [];
  },
  async onUnload(services) {},
});

export default definition;
```

`defineModule()` is an identity function that preserves the literal type, so a typo in a field name
fails the build rather than the boot. `name`, `displayName`, `emoji`, `description`, `version`,
`config`, `commands`, `listeners`, and `tasks` are required. `onLoad` and `onUnload` are optional, so
a module with nothing to set up can leave them out.

| Hook                                           | Contract                                                                                                                                                                                                                                        |
| :--------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onLoad(services)`                             | Runs while the module is being loaded. Return a `Disposer[]`; disposers run on unload and on reload before the new `onLoad`. A throw fails the load and the module is not mounted. The hook has 30 seconds before the loader reports a timeout. |
| `onUnload(services)`                           | Runs before disposers during unload and reload.                                                                                                                                                                                                 |
| `onReady(services)`                            | Runs once the Discord client is ready, and again after a reload if the client is already ready.                                                                                                                                                 |
| `onCommandError(error, interaction, services)` | Runs when a command from this module throws. Return `true` to suppress the default error card and error-store record.                                                                                                                           |

Loading is transactional: `reload()` snapshots the manifest and definition, runs `onUnload`, runs
disposers, then runs the new `onLoad`. If the new `onLoad` throws, the previous definition is loaded
again; if that also fails, the module is removed from the runtime.

A manifest that fails validation, an unsatisfied `dependencies` range, a declared `conflicts` entry,
or a throwing `onLoad` is a load failure. `loadAll()` collects failures and throws
`ModuleLoadError`; the bot logs `Failed to load N module(s): …` and exits. Fix or remove the module.
There is no partial boot.

Module enablement is never read from the module. The `GuildModule` table is the only enablement
source of truth, and the module host gates commands, components, and listeners on it.

---

## 4. Configuration

The manifest describes the shape for the dashboard; the module owns the schema and the read path.
There is no generated config object. The one place the core reads `definition.config` is the settings
RPC (`POST /api/v1/guilds/:id/settings`), which safe-parses a dashboard patch against it before
storing. If `config` is not a Zod schema, that write is rejected with `module_config_schema_missing`.

```ts
import type { ModuleServices } from "@lumi/module-kit";
import { z } from "zod";

const ConfigKey = "my-module";

const ConfigSchema = z.object({
  channelId: z.string().nullable().default(null),
  threshold: z.number().int().min(1).max(100).default(10),
});

type Config = z.infer<typeof ConfigSchema>;

async function readConfig(
  services: ModuleServices,
  guildId: string,
): Promise<Config> {
  const stored = await services.moduleConfig.read(guildId, ConfigKey);
  return ConfigSchema.parse(stored ?? {});
}
```

`services.moduleConfig` has two methods: `read(guildId, key)` and `save(guildId, key, value)`.
Both store JSON in the guild settings record under `key`; pass the manifest's `configKey`, or the
module name when the manifest has none. Parse defensively: a guild may still hold an older shape.

Never add an `enabled` key to a config schema. Enablement lives in `GuildModule`.

`services.config` is the guild-level settings accessor (`get`, `getAll`, `set`, `update`, `reset`) for
core keys such as `prefix` and `enforcePermits`. It is not where module config belongs.

---

## 5. Commands

```ts
import { type CommandDefinition, DefaultPrefix } from "@lumi/module-kit";
import { ephemeralCard, makeSuccessCard } from "@lumi/ui";
import { PermissionFlagsBits, SlashCommandBuilder } from "discord.js";

const ping: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("mymod-ping")
    .setDescription("Check the module is alive"),
  guildOnly: true,
  botPermissions: [PermissionFlagsBits.SendMessages],
  cooldownSeconds: 5,
  concurrency: 1,
  async execute(interaction) {
    await interaction.reply(
      ephemeralCard(makeSuccessCard("Pong", `Prefix is \`${DefaultPrefix}\`.`)),
    );
  },
};
```

- `data` is a `SlashCommandBuilder` (or options/subcommands-only builder). The name comes from the
  builder, not from the definition.
- `execute(interaction, services)` receives `ModuleServices`, never `BotServices`.
- `autocomplete(interaction, services)` is optional.
- Module commands are server-only: dispatch rejects them in DMs before `execute` runs.
- Command names are globally unique. Registering `/mymod-ping` twice throws at boot.
- Every guard below is enforced in [`src/core/commandGuards.ts`](../../src/core/commandGuards.ts)
  before `execute`, for slash and prefix commands alike:

| Field                      | Effect                                                                            |
| :------------------------- | :-------------------------------------------------------------------------------- |
| `botPermissions`           | Replies `Missing Bot Permissions` naming the flags the bot lacks.                 |
| `userPermissions`          | Replies `Missing Permissions` naming the flags the member lacks.                  |
| `requiredPermit`           | Evaluates the permit node via `hasPermitAccess`; replies `Missing Permit`.        |
| `requiresAdmin`            | Requires Manage Server or an admin permit; replies `Missing Permissions`.         |
| `ownerOnly`                | Bot owners only (`OWNER_IDS` plus the application owner).                         |
| `guildOnly`                | Server-only; module commands are already server-only.                             |
| `dmPermission`             | `false` behaves like `guildOnly` for built-ins.                                   |
| `defaultMemberPermissions` | Applied to the slash payload and re-checked for prefix commands.                  |
| `cooldownSeconds`          | Per-user, per-command cooldown; replies `Slow Down`.                              |
| `concurrency`              | Per-user in-flight limit; replies `Already Running`.                              |
| `timeoutMs`                | Lock TTL for the concurrency slot.                                                |
| `aliases`, `prefixOnly`    | Prefix-command matching; `prefixOnly` keeps the command out of the slash payload. |

Panic mode and module locks also short-circuit module commands before `execute`.

---

## 6. Components

Buttons, select menus, and modal submits are declared, not wired as `interactionCreate` listeners:

```ts
import type { ComponentHandlerDefinition } from "@lumi/module-kit";
import { ephemeralCard, makeInfoCard } from "@lumi/ui";

const dismiss: ComponentHandlerDefinition = {
  customIdPrefix: "my-module:dismiss:",
  guildOnly: true,
  cooldownSeconds: 2,
  async handler(interaction) {
    await interaction.reply(
      ephemeralCard(makeInfoCard("Dismissed", "Nothing else to do.")),
    );
  },
};
```

- At least one of `customIdPrefix` or `customIdPattern` is required; the registry throws otherwise.
  When both are set, the pattern is matched first.
- Prefix handlers are sorted longest-prefix-first, so `my-module:dismiss:` wins over `my-module:`.
- `handler(interaction, services)` receives `MessageComponentInteraction | ModalSubmitInteraction`.
- The same guard fields as commands apply: `guildOnly`, `requiresAdmin`, `ownerOnly`,
  `requiredPermit`, `botPermissions`, `userPermissions`, `cooldownSeconds`.
- Handlers are registered when the module attaches and removed when it detaches.

---

## 7. Listeners

```ts
import type { ListenerDefinition } from "@lumi/module-kit";
import type { Message } from "discord.js";

const seen: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services) {
    if (!message.inGuild() || message.author.bot) return;
    await services.db.cache.incr(`my-module:seen:${message.guildId}`, 60_000);
  },
};
```

The handler is called as `handler(...eventArgs, services)`: every Discord.js event argument first,
then `ModuleServices` last. Because the type is `(...args: never[]) => Promise<void>`, annotate the
parameters you use or they are inferred as `never`.

- Set `once: true` for one-shot events.
- Events that carry a guild are dropped when the module is disabled in that guild. Events without a
  guild (such as `ready`) always run.
- Listener errors are logged with the module name; a broken listener never crashes the process.

---

## 8. Tasks

```ts
import type { TaskDefinition } from "@lumi/module-kit";

const sweep: TaskDefinition = {
  name: "sweep",
  cron: "*/15 * * * *",
  timezone: "UTC",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      await services.db.cache.del(`my-module:seen:${guild.id}`);
    }
  },
};
```

- Five-field cron (`minute hour day-of-month month day-of-week`), validated by `@lumi/cron` when the
  module attaches. An invalid expression logs an error and the task is not registered.
- The job name is `<module>:<name>`; `timezone` is optional.
- Each cluster runs each due job once. The lock key includes `CLUSTER_ID`, so replicas inside one
  cluster cannot run the same task twice, while clusters that own different shard slices each run it.
  A task must iterate only the guilds its own process can see and must tolerate a retry.
- Task handlers receive `ModuleServices` only; they do not receive an interaction.

---

## 9. Data and caches

`ModuleServices` is the only surface a module may use. It exposes no Prisma client, no Redis client,
and no raw logger. `prisma` and `redis` are never projected.

| Field           | Type                                  | Notes                                                                                                                                                                                                                               |
| :-------------- | :------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client`        | `Client`                              | Discord.js client.                                                                                                                                                                                                                  |
| `permits`       | `PermitRepository`                    | Permit chains; prefer `hasPermitAccess`.                                                                                                                                                                                            |
| `config`        | `ModuleConfigAccess`                  | Guild settings: `get`, `getAll`, `set`, `update`, `reset`.                                                                                                                                                                          |
| `moduleConfig`  | `ModuleConfigService`                 | `read` / `save` JSON under the manifest `configKey`.                                                                                                                                                                                |
| `ui`            | `typeof @lumi/ui`                     | Card builders.                                                                                                                                                                                                                      |
| `scheduler`     | `DistributedScheduler`                | Cron `tasks` plus durable one-off jobs (`registerHandler`, `scheduleIn`, `scheduleAt`, `cancel`, `reschedule`).                                                                                                                     |
| `observability` | `{ logger, healthMonitor? }`          | Structured logging.                                                                                                                                                                                                                 |
| `modules`       | `{ isEnabled(guildId, name) }`        | Read-only enablement view.                                                                                                                                                                                                          |
| `db`            | `DatabaseServices`                    | Typed repositories (`db.leveling`, `db.economy`, `db.stats`, `db.tickets`, `db.roleMenus`, `db.roles`, `db.security`, `db.verification`, `db.utility`, `db.moderation`, `db.audio`, `db.moduleData`) plus the Redis `cache` facade. |
| `data`          | `ScopedDataStore`                     | Scoped key-value store on `module_data`.                                                                                                                                                                                            |
| `cache`         | `NamespacedCache` (optional)          | Namespaced L1+L2 cache, already scoped to this module.                                                                                                                                                                              |
| `locks`         | `ModuleLockService`                   | Distributed lock and cooldown primitives used by `withKeyLock` and `claimCooldown`.                                                                                                                                                 |
| `paths`         | `ModulePaths` (optional)              | `dataDir` = `data/modules/<name>`; `resolveData(...parts)` rejects traversal.                                                                                                                                                       |
| `capabilities`  | `ModuleCapabilityRegistry` (optional) | `provide`, `get`, `has`; entries are removed on unload.                                                                                                                                                                             |
| `shop`          | `ModuleShopService` (optional)        | Register perks the economy shop can sell. Entries are removed on unload.                                                                                                                                                            |
| `modlog`        | `ModuleModlogService` (optional)      | `registerCaseType`, `createCase`, `closeCase`, `listExpiredCases`.                                                                                                                                                                  |
| `rpc`           | `ModuleRpcService` (optional)         | `registerRoute` for imperative routes.                                                                                                                                                                                              |
| `moduleName`    | `string` (optional)                   | Set when the host acts on behalf of a module.                                                                                                                                                                                       |
| `discord`       | `{ PermissionFlagsBits }`             | Permission flag constants without importing discord.js internals.                                                                                                                                                                   |

### Durable one-off jobs

Declarative `tasks` cover cron work. For reminders, temporary punishments, or expiries, register a
typed handler once and enqueue rows that survive restarts:

```ts
services.scheduler.registerHandler<{ guildId: string; userId: string }>(
  "reminder:deliver",
  async ({ payload }) => {
    // deliver, then return nothing (finished) or { delay, update } to rerun
  },
);

const job = await services.scheduler.scheduleIn(
  "reminder:deliver",
  60_000,
  payload,
);
await services.scheduler.cancel(job.id);
```

Handlers may return `{ finished: true }`, `{ delay, update }`, `{ update }`, or `{ ignore: true }`.
When a worker crashes, its lease expires and another replica retries with exponential backoff.

### Persistence

Use `services.data` for feature state. It is backed by `module_data` with L1+L2 caching and per-key
locking, and `dataLifecycle` hooks receive the same store when they export or delete user data.

```ts
import { TTL } from "@lumi/module-kit";

const store = services.data.guild(guildId);
await store.set("last", { text, at: Date.now() });
const count = await store.incr("count", 1, { ttlMs: TTL.moduleData });
```

Scopes: `guild`, `user`, `member`, `channel`, `role`, `global`, `custom(namespace, ...ids)`. Methods:
`get`, `getMany`, `getOrDefault`, `set`, `delete`, `incr`, `incrBounded`, `take`, `takeIf`, `list`,
`clear`, `withLock`. `defineSchema(accessor, defaults)` returns a typed store.

### Selling a shop perk

If your feature can be bought, register a perk instead of making economy import your module. The
registry is core-owned, so load order does not matter, and the entry is removed when your module is
unloaded.

```ts
import {
  defineModule,
  type ModuleServices,
  type ShopPerkDefinition,
} from "@lumi/module-kit";

function xpBoost(services: ModuleServices): ShopPerkDefinition {
  return {
    key: "my-module.xp_boost",
    name: "XP Boost",
    description: "Extra XP for a while.",
    defaultPrice: 500,
    defaultDurationDays: 7,
    async grant(purchase) {
      await services.data
        .member(purchase.guildId, purchase.userId)
        .set(`boost:${purchase.purchaseId}`, { expiresAt: purchase.expiresAt });
      return { ok: true };
    },
    async revoke(purchase) {
      await services.data
        .member(purchase.guildId, purchase.userId)
        .delete(`boost:${purchase.purchaseId}`);
    },
  };
}

export default defineModule({
  // ...
  async onLoad(services) {
    return services.shop ? [services.shop.register(xpBoost(services))] : [];
  },
});
```

Economy handles the price, debit, refund, stock, limits, sales, and the expiry sweep. `grant` gets
`{ guildId, userId, purchaseId, expiresAt, quantity }`; return `{ ok: false, detail }` when you cannot
deliver, and make `revoke` safe to call twice. Store your own state in `services.data`. Perks show up
in `/shop-admin perks`; owners add them with `/shop-admin add kind:perk perk:my-module.xp_boost`.

### Caching

Two cache APIs exist and they are not interchangeable:

- **First-party modules use `services.db.cache`** (`CacheFacade`). It is the shared Redis JSON
  facade, is not namespaced, and is what `biome.json` points modules at. Prefix every key with the
  module name.
- **Add-ons use `services.cache`** (`NamespacedCache`), which is already scoped to `mod:<module>` and
  carries L1, negative caching, and single-flight helpers such as `getOrLoad`.

Do not reach for `@lumi/cache`, `@lumi/redis`, `@lumi/db`, `ioredis`, or `@prisma/client` from a
module or add-on: Biome fails the lint, and the runtime never hands a module those clients.

---

## 10. Permits

Declare every node the module evaluates in `permitNodes` so it appears in the `/lumi` permit editor
and in `GET /api/v1/permits/nodes`:

```ts
const MyPermitNode = "my-module.manage";
```

Command-level checks use `requiredPermit`. For checks inside a listener or a component, call the
single gate:

```ts
import { hasPermitAccess, permitActorFromInteraction } from "@lumi/permits";

const allowed = await hasPermitAccess(
  services,
  permitActorFromInteraction(interaction),
  MyPermitNode,
  { memberPermissions: interaction.memberPermissions },
);
```

Node names are dot-separated (`mod.ban`, `tickets.claim`, `my-module.manage`). `*` and the security
whitelist scopes are bot-owner only. While a guild leaves `enforcePermits` off, members with
Administrator or Manage Server are allowed without a permit. Turning `enforcePermits` on removes that
bypass, so managers need a real permit like everyone else.

---

## 11. RPC routes

A module can publish HTTP routes while it is loaded. Declarative routes are mounted and unmounted
with the module; `services.rpc.registerRoute(...)` does the same imperatively and returns a disposer.

```ts
import type { ModuleRpcRoute } from "@lumi/module-kit";

const routes: readonly ModuleRpcRoute[] = [
  {
    path: "/api/v1/guilds/:guildId/my-module",
    method: "GET",
    async handler(ctx, services) {
      const guildId = ctx.params.guildId ?? "";
      ctx.finish(200, {
        enabled: services.modules.isEnabled(guildId, "my-module"),
      });
    },
  },
];
```

- `path` is a template with `:params` and an optional trailing `*`, or a `RegExp` with named groups.
- `method` defaults to any method; pass one or an array.
- `auth` defaults to `true`, which requires the bot's bearer token. Set `auth: false` only for
  genuinely public endpoints.
- `handler(ctx, services)` receives `ctx.req`, `ctx.res`, `ctx.url`, `ctx.pathname`, `ctx.method`,
  `ctx.params`, `ctx.finish(status, body)`, and `ctx.readJsonBody(timeoutMs)`.
- Module routes are matched before the core guild routes, so a module may claim a sub-path of
  `/api/v1/guilds/:id`.

Existing examples: `modules/security/backups/index.ts` (backup preview/restore) and
`modules/community/audio/rpc.ts` (audio control).

---

## 12. GDPR `dataLifecycle`

Any module that stores user-scoped state must implement both hooks:

```ts
import type { ModuleDataLifecycle } from "@lumi/module-kit";

const dataLifecycle: ModuleDataLifecycle = {
  async exportUserData(services, guildId, userId) {
    return services.data.guild(guildId).get(`profile:${userId}`);
  },
  async deleteUserData(services, guildId, userId) {
    const existed = await services.data
      .guild(guildId)
      .delete(`profile:${userId}`);
    return { deleted: existed ? 1 : 0 };
  },
};
```

- Each hook gets 10 seconds and modules run four at a time; a timeout is reported as a failure for
  that module, not for the whole request.
- Return anything JSON-serialisable from `exportUserData`.
- `deleteUserData` returns `{ deleted, anonymised, notes }`; all fields are optional.
- Also delete derived data (Redis keys, files under `services.paths.dataDir`) here.
- Describe what is stored in `manifest.endUserDataStatement`.

---

## 13. Testing

`@lumi/module-kit/testing` exports `createMockModuleServices(overrides?)`: in-memory `data`,
`db` (including `db.cache` and `db.moduleData`), `locks`, `cache`, `moduleConfig`,
`modules.isEnabled`, a silent logger, and a minimal client object. No PostgreSQL, Redis, or gateway connection is required.

```ts
import { createMockModuleServices } from "@lumi/module-kit/testing";
import { describe, expect, it } from "vitest";
import myModule from "../index.ts";

describe("my-module", () => {
  it("runs its scheduled task", async () => {
    const services = createMockModuleServices();
    for (const task of myModule.tasks) {
      await task.handler(services);
    }
    expect(services.data).toBeDefined();
  });
});
```

Tests live in `modules/<category>/<name>/tests/*.test.ts` or `tests/unit/*.test.ts` and run with
`bunx vitest run <path>`. Database-backed suites need PostgreSQL and Redis; see
[`agents/conventions/testing.md`](../../agents/conventions/testing.md).

---

## 14. Complete example

The module below is checked into the repository at
[`tests/unit/fixtures/authoring-example/`](../../tests/unit/fixtures/authoring-example/) and its
manifest is validated by `tests/unit/authoring-example.test.ts` on every test run. Copy the
directory into `modules/<category>/authoring-example/`, run the bot, and enable the module from
`/lumi` to exercise it against a real guild.

`manifest.json`

```json
{
  "apiVersion": 3,
  "name": "authoring-example",
  "displayName": "Authoring Example",
  "emoji": "🧪",
  "description": "Reference module embedded in docs/authoring/module.md.",
  "version": "1.0.0",
  "category": "Example",
  "entry": "index.ts",
  "configKey": "authoring-example",
  "endUserDataStatement": "Stores a per-guild daily highlight counter and the last highlight posted per guild.",
  "dependencies": {},
  "requirements": [],
  "conflicts": [],
  "configFields": [
    {
      "key": "channelId",
      "label": "Highlight Channel",
      "type": "channel",
      "description": "Channel where /highlight is expected to post.",
      "default": null
    },
    {
      "key": "maxPerDay",
      "label": "Max Per Day",
      "type": "number",
      "description": "Maximum highlights a member may post per day.",
      "default": 5,
      "min": 1,
      "max": 50,
      "integer": true
    }
  ]
}
```

`index.ts`

```ts
import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  defineModule,
  type ListenerDefinition,
  type ModuleDataLifecycle,
  type ModuleRpcRoute,
  type ModuleServices,
  type TaskDefinition,
  TTL,
} from "@lumi/module-kit";
import { ephemeralCard, makeInfoCard, makeSuccessCard } from "@lumi/ui";
import { type Message, SlashCommandBuilder } from "discord.js";
import { z } from "zod";

const ConfigKey = "authoring-example";
const PermitNode = "authoring-example.manage";

const ConfigSchema = z.object({
  channelId: z.string().nullable().default(null),
  maxPerDay: z.number().int().min(1).max(50).default(5),
});

type Config = z.infer<typeof ConfigSchema>;

function scopedData(services: ModuleServices, guildId: string) {
  if (!services.data) throw new Error("Scoped data store is unavailable.");
  return services.data.guild(guildId);
}

async function readConfig(
  services: ModuleServices,
  guildId: string,
): Promise<Config> {
  const stored = await services.moduleConfig.read(guildId, ConfigKey);
  return ConfigSchema.parse(stored ?? {});
}

const highlightCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("highlight")
    .setDescription("Share a highlight with this server")
    .addStringOption((option) =>
      option
        .setName("text")
        .setDescription("What to highlight")
        .setMaxLength(200)
        .setRequired(true),
    ),
  requiredPermit: PermitNode,
  cooldownSeconds: 10,
  concurrency: 1,
  async execute(interaction, services) {
    const guildId = interaction.guildId;
    if (!guildId) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("Server only", "Highlights are stored per server."),
        ),
      );
      return;
    }

    const config = await readConfig(services, guildId);
    const store = scopedData(services, guildId);
    const day = new Date().toISOString().slice(0, 10);
    const claim = await store.incrBounded(`days:${day}`, 1, {
      max: config.maxPerDay,
      ttlMs: TTL.moduleData,
    });
    if (!claim.ok) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard(
            "Daily limit reached",
            `This server allows ${config.maxPerDay} highlights per member per day.`,
          ),
        ),
      );
      return;
    }

    const text = interaction.options.getString("text", true);
    await store.set("last", {
      userId: interaction.user.id,
      text,
      at: Date.now(),
    });
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Highlight posted", [
          { label: "Author", value: `<@${interaction.user.id}>` },
          { label: "Text", value: text },
          {
            label: "Remaining today",
            value: String(Math.max(0, config.maxPerDay - claim.value)),
          },
        ]),
      ),
    );
  },
};

const dismissComponent: ComponentHandlerDefinition = {
  customIdPrefix: "authoring-example:dismiss:",
  guildOnly: true,
  async handler(interaction) {
    await interaction.reply(
      ephemeralCard(makeInfoCard("Dismissed", "The highlight was dismissed.")),
    );
  },
};

const activityListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;
    await services.db.cache.incr(
      `authoring-example:seen:${message.guildId}`,
      TTL.moduleData,
    );
  },
};

const pruneTask: TaskDefinition = {
  name: "prune-activity",
  cron: "0 4 * * *",
  timezone: "UTC",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      await services.db.cache.del(`authoring-example:seen:${guild.id}`);
    }
  },
};

const dataLifecycle: ModuleDataLifecycle = {
  async exportUserData(services, guildId, userId) {
    const last = await scopedData(services, guildId).get<{
      userId: string;
      text: string;
      at: number;
    }>("last");
    return last?.userId === userId ? last : null;
  },
  async deleteUserData(services, guildId, userId) {
    const last = await scopedData(services, guildId).get<{ userId: string }>(
      "last",
    );
    if (last?.userId !== userId) return { deleted: 0 };
    await scopedData(services, guildId).delete("last");
    return { deleted: 1 };
  },
};

const rpcRoutes: readonly ModuleRpcRoute[] = [
  {
    path: "/api/v1/guilds/:guildId/highlights",
    method: "GET",
    async handler(ctx, services) {
      const guildId = ctx.params.guildId ?? "";
      const last = await scopedData(services, guildId).get("last");
      ctx.finish(200, { last });
    },
  },
];

export default defineModule({
  name: "authoring-example",
  displayName: "Authoring Example",
  emoji: "🧪",
  description: "Reference module embedded in docs/authoring/module.md.",
  version: "1.0.0",
  config: ConfigSchema,
  dataLifecycle,
  commands: [highlightCommand],
  components: [dismissComponent],
  rpcRoutes,
  listeners: [activityListener],
  tasks: [pruneTask],
  permitNodes: [PermitNode],
  async onLoad(services) {
    services.observability.logger.info("[authoring-example] loaded");
    return [
      () => {
        services.observability.logger.info("[authoring-example] disposed");
      },
    ];
  },
  async onReady(services) {
    services.observability.logger.info("[authoring-example] ready");
  },
  async onUnload(services) {
    services.observability.logger.info("[authoring-example] unloaded");
  },
});
```

---

## 15. Checklist

1. `manifest.json` parses with `validateManifest()` and `name` matches the directory.
2. The entry file default-exports `defineModule()` with the same `name`.
3. Module config is parsed by the module; no `enabled` key.
4. Commands declare their own permission gates; nothing checks `Administrator` manually.
5. User-facing replies are `@lumi/ui` cards, never `EmbedBuilder` or `embeds`.
6. `dataLifecycle` covers every user-scoped store.
7. `permitNodes` lists every node the module evaluates.
8. `bunx biome check modules/<category>/<name>` and `bunx vitest run modules/<category>/<name>/tests` pass.
