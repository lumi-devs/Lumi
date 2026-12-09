# Writing a third-party add-on

An add-on is a module that lives in `data/addons/<name>/` instead of `modules/`. It uses the same
service object and UI builders as a built-in module, with one difference: an add-on comes from a
repository you did not write, so the installer validates it before it can load.

Read [module.md](./module.md) first. This page covers what changes for add-ons and the rules the
validator applies. Packaging and distribution are in [packaging.md](./packaging.md).

---

## 1. Layout

```text
data/addons/authoring-addon/
├── manifest.json     required
├── index.ts          required; manifest "entry"
├── README.md         recommended
└── LICENSE           recommended for distribution
```

- Discovery under `data/addons/` is flat: only direct child directories are examined, never nested
  ones. The installer requires the directory name to equal `manifest.name`; validating a directory
  that is not installed yet reports a mismatch as an advisory finding.
- Symbolic links are skipped by discovery and rejected by the validator. A linked directory is not
  an install.
- `package.json`, `node_modules/`, `.npmrc`, and `bunfig.toml` may not be shipped. When
  `manifest.requirements` is non-empty, the installer generates them after validation.
- One directory is one add-on. A repository may contain several add-on directories side by side; the
  add-on manager lists the direct children that contain a `manifest.json`.

---

## 2. The module surface

`ModuleServices` is the same interface for both tracks
([`packages/module-contracts/src/types.ts`](../../packages/module-contracts/src/types.ts)). The
projection in `servicesForModule()` narrows it for add-ons: first-party modules receive the full
`services.db` repository set, while add-ons receive `db` as the cache facade only. Neither track
receives a Prisma client, a Redis client, or a raw logger.

What an add-on can use:

| Field                    | Notes                                                                                    |
| :----------------------- | :--------------------------------------------------------------------------------------- |
| `services.data`          | `ScopedDataStore` with `guild`, `user`, `member`, `channel`, `role`, `global`, `custom`. |
| `services.cache`         | `NamespacedCache`, already scoped to `mod:<name>`. This is the add-on cache API.         |
| `services.moduleConfig`  | `read` / `save` JSON under `manifest.configKey`.                                         |
| `services.config`        | Guild settings (`prefix`, `enforcePermits`, …).                                          |
| `services.permits`       | Permit checks: use `hasPermit(services, interaction, node)` from `@lumi/addon-kit`.      |
| `services.ui`            | `@lumi/ui` card builders.                                                                |
| `services.paths`         | `dataDir`, `resolveData(...parts)`.                                                      |
| `services.capabilities`  | `provide`, `get`, `has`; removed on unload.                                              |
| `services.shop`          | Register perks the economy shop can sell; removed on unload.                             |
| `services.modlog`        | `registerCaseType`, `createCase`.                                                        |
| `services.rpc`           | `registerRoute` for imperative routes; declarative `rpcRoutes` also work.                |
| `services.scheduler`     | `DistributedScheduler` for dynamic jobs.                                                 |
| `services.observability` | `{ logger, healthMonitor? }`.                                                            |
| `services.discord`       | `{ PermissionFlagsBits }`.                                                               |
| `services.client`        | Discord.js client.                                                                       |
| `services.modules`       | `isEnabled(guildId, name)`.                                                              |
| `services.locks`         | Distributed lock primitive used by `withKeyLock` and `claimCooldown`.                    |

Add-ons never receive the database repositories: `services.db` is reduced to the `cache` facade, so
there is no Prisma path into bot-owned tables. Use `services.data` for state and `services.cache` for
ephemeral values. Do not import `@lumi/cache`, `@lumi/redis`, `@lumi/db`, `ioredis`, or
`@prisma/client`: Biome blocks those imports for `data/addons/**`.

`@lumi/addon-kit` is the add-on SDK: `defineAddon`, `defineConfig`, `hasPermit`,
`deleteGuildUserData`, `deleteUserData`, and the shop perk types.

### Selling a perk in the economy shop

The economy module can sell a feature your add-on owns. Register a perk in `onLoad`; economy handles
the price, charge, refund, stock, limits, and expiry sweep.

```ts
import {
  type AddonServices,
  defineAddon,
  type ShopPerkDefinition,
} from "@lumi/addon-kit";

function slotPerk(services: AddonServices): ShopPerkDefinition {
  return {
    key: "confessions.anonymous_slot",
    name: "Anonymous Slot",
    description: "Post one confession without waiting.",
    defaultPrice: 750,
    defaultDurationDays: 3,
    async grant(purchase) {
      await services.data
        .guild(purchase.guildId)
        .set(`slot:${purchase.userId}`, { expiresAt: purchase.expiresAt });
      return { ok: true };
    },
    async revoke(purchase) {
      await services.data
        .guild(purchase.guildId)
        .delete(`slot:${purchase.userId}`);
    },
  };
}

export default defineAddon({
  // ...
  async onLoad(services) {
    return services.shop ? [services.shop.register(slotPerk(services))] : [];
  },
});
```

Keys look like `namespace.feature`. `grant` receives `{ guildId, userId, purchaseId, expiresAt,
quantity }`; return `{ ok: false, detail }` when delivery is impossible, and make `revoke` safe to
call twice. Keep the state in `services.data`, not in memory: a restart must not lose an active
purchase. A disabled add-on is removed from the registry, so new purchases fail instead of charging
for nothing.

---

## 3. Developer loop

```sh
bun run addon:create my-addon                       # scaffold data/addons/my-addon
bun run addon:validate data/addons/my-addon         # blocked findings exit non-zero
bun run dev:bot                                     # or restart the running bot
```

Editing an add-on that is already loaded:

```sh
cp -r ../my-addon/. data/addons/my-addon/
/owner reload module:my-addon
```

`bun run addon:link <path>` copies the add-on directory into `data/addons/<name>`. Discovery
skips symlinks on purpose, so a copy is the supported development path. Re-run the command after
editing the source, then reload with `/owner reload module:<name>`.

`bun run addon:unlink <name>` removes that copy from `data/addons/`.

---

## 4. Guideline rules

`bun run addon:validate <path>` (and the same validator the installer runs,
[`packages/downloader/src/validate.ts`](../../packages/downloader/src/validate.ts)) splits findings
into two severities.

**Blocked**: the add-on cannot work as packaged. An install or load stops.

| Code               | Cause                                                                                 |
| :----------------- | :------------------------------------------------------------------------------------ |
| `root`             | The add-on directory is a symlink or not a directory.                                 |
| `manifest`         | `manifest.json` is missing or fails `ModuleManifestSchema`.                           |
| `manifest-name`    | Installed name does not match `manifest.name`.                                        |
| `entry`            | `entry` escapes the directory, is not a script, or does not exist.                    |
| `requirement`      | A `requirements` entry is not a registry package spec.                                |
| `vendored`         | `package.json`, `node_modules`, `.npmrc`, or `bunfig.toml` is present before install. |
| `symlink`          | A symbolic link exists anywhere in the tree.                                          |
| `unsupported-file` | A non-regular file (socket, FIFO, device) exists in the tree.                         |
| `import-escape`    | A relative import resolves outside the add-on directory.                              |

**Advisory**: a guideline, shown to the installer and logged at load. It never blocks.

| Code                   | Cause                                                                                                       |
| :--------------------- | :---------------------------------------------------------------------------------------------------------- |
| `builtin`              | Imports a Node/Bun builtin outside `crypto`, `path`, `util`, `buffer`, `events`, `stream`, `url`, `assert`, `bun:test`. |
| `internal-package`     | Imports an internal host package other than `@lumi/addon-kit`, `@lumi/module-kit`, and `@lumi/ui`.          |
| `undeclared-package`   | Imports a package that is not a host runtime package and is not in `requirements`.                          |
| `computed-import`      | Uses `import()` / `require()` with a non-literal specifier, or `import.meta.require`.                       |
| `manifest-name`        | Pre-install directory name differs from `manifest.name`.                                                    |
| `internal-requirement` | `requirements` lists an internal `@lumi/*` package.                                                         |
| `hard-link`            | A file has more than one hard link.                                                                         |
| `path-unreadable`      | A path could not be inspected.                                                                              |

Host runtime packages, importable without a `requirements` entry: `discord.js`,
`@discordjs/builders`, `@discordjs/formatters`, `zod`, `@lumi/addon-kit`, `@lumi/module-kit`,
`@lumi/ui`. Anything else must be declared. `canvas` resolves from the host but is not on the
allowlist, so importing it is an advisory; avoid it.

---

## 5. What is _not_ isolated

Be honest about this before installing anything:

- Add-ons run **in the bot's own Bun process**, with the bot's user, its open database pool, its
  Redis connection, and its environment variables. A crash, an infinite loop, or a memory leak affects
  the whole bot.
- The validator is **static**. It scans literal import specifiers with `Bun.Transpiler` and checks a
  few textual patterns. `eval`, `new Function`, `globalThis` lookups, `process.binding`, computed
  `require` hidden behind indirection, and any runtime `fetch` are not prevented.
- Advisory findings never block. An add-on with ten advisories installs if it has no blocked finding.
- `process.env` in an add-on includes `BOT_TOKEN`, `DATABASE_URL`, `REDIS_PASSWORD`, and
  `RPC_INTERNAL_TOKEN`. `data/`, the SQL port, and the RPC port are reachable from inside the same
  process, with the same credentials.
- There is no per-add-on permission model, no sandbox, no seccomp profile, and no resource limit.
  Isolation is a deployment decision: run the bot in a container with the least data it needs, and
  install only repositories you have read.

Treat installing a repository as running its code as root. Pin the commit (see
[packaging.md](./packaging.md)) and review the diff before updating.

---

## 6. `manifest.requirements`

External npm dependencies go in the manifest, never in a vendored `package.json`:

```json
{
  "requirements": ["ms@^2.1.3", "@scope/helper@~1.4.0"]
}
```

- Only registry specs are accepted: an optional `@scope/`, a package name, and an optional
  `@range`. Git URLs, `file:`, `link:`, `workspace:`, HTTP tarballs, and paths are rejected.
- Installed with `bun add --production --ignore-scripts --no-save` inside the add-on directory, after
  validation, with a 120-second timeout. Lifecycle scripts never run.
- `@lumi/*` requirements are advisory-only and pointless: the host already resolves them.
- Requirements are installed into a freshly staged copy on every install and update, so removing an
  entry takes effect on the next update or reinstall, not in the running process.

---

## 7. Installing, updating, pinning

All of this is driven by the dashboard's add-on page or the RPC endpoints in
[`src/core/rpc/addons.ts`](../../src/core/rpc/addons.ts), and implemented in
[`packages/downloader/src/manager.ts`](../../packages/downloader/src/manager.ts).

1. **Add a repository**: HTTPS URL plus optional branch. The clone is staged and renamed into
   `data/repos/<repo>`, and the commit is recorded.
2. **Install an add-on**: the source directory is copied to `data/addons/.staging/<name>-<uuid>`,
   validated, checked for name and conflict collisions, its requirements installed, then committed
   with an atomic rename over `data/addons/<name>`.
3. **Update**: the repository is fetched, each tracked module is re-staged and re-validated, the
   current directory is backed up to `data/addon-backups/<name>`, and the new one is swapped in and
   reloaded. A failure restores every module it already replaced and restores the repository to the
   previous commit.
4. **Pin**: `pinned` is stored per installed add-on. Pinned add-ons are skipped by repository
   updates and by auto-update; everything else in the repository still moves.
5. **Auto-update**: a Redis hash (`lumi:addons:autoupdate:state`) holds `enabled`,
   `intervalMinutes` (5 to 10080, default 360), and `lastCheckedAt`. A scheduler job runs every minute,
   takes a 15-minute lock, and updates only when the interval has elapsed.

Uninstalling removes the installed directory, its backup copy, and the database row, but leaves the
cloned repository in place.

---

## 8. Complete example

Checked in at [`tests/unit/fixtures/authoring-addon/`](../../tests/unit/fixtures/authoring-addon/).
`tests/unit/authoring-addon.test.ts` validates the manifest **and** runs `validateAddon()` over the
directory on every test run, so this example is guaranteed to install cleanly.

`manifest.json`

```json
{
  "apiVersion": 3,
  "name": "authoring-addon",
  "displayName": "Authoring Add-on",
  "emoji": "🔌",
  "description": "Reference add-on embedded in docs/authoring/addon.md.",
  "version": "1.0.0",
  "category": "Example",
  "entry": "index.ts",
  "configKey": "authoring-addon",
  "endUserDataStatement": "Stores a welcome timestamp per member and a per-guild greeting counter.",
  "requirements": [],
  "conflicts": [],
  "configFields": [
    {
      "key": "greeting",
      "label": "Greeting",
      "type": "string",
      "description": "Message shown by /addon-hello.",
      "default": "Hello from an add-on."
    }
  ]
}
```

`index.ts`

```ts
import {
  type CommandDefinition,
  type ComponentHandlerDefinition,
  type ListenerDefinition,
  type ModuleDataLifecycle,
  type ModuleServices,
  type TaskDefinition,
} from "@lumi/module-kit";
import { defineAddon } from "@lumi/addon-kit";
import { ephemeralCard, makeInfoCard, makeSuccessCard } from "@lumi/ui";
import { type GuildMember, SlashCommandBuilder } from "discord.js";
import { z } from "zod";

const ConfigSchema = z.object({
  greeting: z.string().default("Hello from an add-on."),
});

const PermitNode = "authoring-addon.greet";

async function greeting(
  services: ModuleServices,
  guildId: string,
): Promise<string> {
  const stored = await services.moduleConfig.read(guildId, "authoring-addon");
  return ConfigSchema.parse(stored ?? {}).greeting;
}

const helloCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("addon-hello")
    .setDescription("Say hello from a third-party add-on"),
  requiredPermit: PermitNode,
  async execute(interaction, services) {
    const guildId = interaction.guildId;
    if (!guildId || !services.data || !services.cache) {
      await interaction.reply(
        ephemeralCard(
          makeInfoCard("Unavailable", "This command needs a server."),
        ),
      );
      return;
    }

    const count = await services.data.guild(guildId).incr("greetings", 1);
    await services.cache?.set(`greetings:${guildId}`, count, 30_000);
    await interaction.reply(
      ephemeralCard(
        makeSuccessCard("Add-on speaking", [
          { label: "Greeting", value: await greeting(services, guildId) },
          { label: "Greetings served", value: String(count) },
        ]),
      ),
    );
  },
};

const ackComponent: ComponentHandlerDefinition = {
  customIdPrefix: "authoring-addon:ack:",
  guildOnly: true,
  async handler(interaction) {
    await interaction.reply(
      ephemeralCard(makeInfoCard("Acknowledged", "Handled by the add-on.")),
    );
  },
};

const welcomeListener: ListenerDefinition = {
  event: "guildMemberAdd",
  async handler(member: GuildMember, services: ModuleServices) {
    if (!services.data || member.user.bot) return;
    await services.data
      .member(member.guild.id, member.id)
      .set("welcomedAt", Date.now());
  },
};

const resetTask: TaskDefinition = {
  name: "reset-counters",
  cron: "0 0 1 * *",
  timezone: "UTC",
  async handler(services) {
    for (const guild of services.client.guilds.cache.values()) {
      await services.cache?.delete(`greetings:${guild.id}`);
    }
  },
};

const dataLifecycle: ModuleDataLifecycle = {
  async exportUserData(services, guildId, userId) {
    return services.data?.member(guildId, userId).get("welcomedAt") ?? null;
  },
  async deleteUserData(services, guildId, userId) {
    const existed = await services.data
      ?.member(guildId, userId)
      .delete("welcomedAt");
    return { deleted: existed ? 1 : 0 };
  },
};

export default defineAddon({
  name: "authoring-addon",
  displayName: "Authoring Add-on",
  emoji: "🔌",
  description: "Reference add-on embedded in docs/authoring/addon.md.",
  version: "1.0.0",
  config: ConfigSchema,
  dataLifecycle,
  commands: [helloCommand],
  components: [ackComponent],
  listeners: [welcomeListener],
  tasks: [resetTask],
  permitNodes: [PermitNode],
  async onLoad(services) {
    services.observability.logger.info("[authoring-addon] loaded");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("[authoring-addon] unloaded");
  },
});
```

Verify it the way the installer will:

```sh
bun run addon:validate tests/unit/fixtures/authoring-addon
# ✅  [PASS] authoring-addon
```

The same validator runs inside the bot when an add-on is installed or mounted. The installer
additionally requires the directory name to equal `manifest.name`; standalone validation reports that
mismatch only as an advisory.
