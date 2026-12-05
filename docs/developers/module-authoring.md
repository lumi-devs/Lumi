# Module Authoring Guide

First-party modules live under `modules/<category>/<name>/` and use `@lumi/module-kit` and `@lumi/ui`. See the **[`@lumi/module-kit` API Reference](./module-kit.md)** for full details on `ScopedDataStore`, `services.*` extensions, `components`, `rpcRoutes`, `onReady`/`onCommandError`, and built-in helpers.

---

## 1. Directory Layout

```text
modules/<category>/<name>/
├── manifest.json     # Required discovery metadata
├── index.ts          # Entrypoint exporting defineModule(...)
├── admin.ts          # Optional Components V2 admin panel & action handlers
└── tests/            # Unit tests
```

---

## 2. `manifest.json` Contract

Modules are discovered strictly from `manifest.json` (no side-effect imports or hidden registries):

```json
{
  "name": "example",
  "displayName": "Example",
  "emoji": "✨",
  "description": "Short description of what the module does.",
  "version": "1.0.0",
  "apiVersion": 2,
  "entry": "index.ts",
  "dependencies": {
    "shared-mod": "^1.0.0"
  },
  "conflicts": [],
  "requirements": [],
  "capabilities": ["commands", "listeners"],
  "configFields": []
}
```

- `name`: Lowercase alphanumeric and hyphens (`^[a-z][a-z0-9-]*$`), matching the directory name.
- `dependencies`: Semver ranges resolved by `ModuleLoader`'s topological DAG. Unsatisfied ranges skip the module.
- `minBotVersion` / `maxBotVersion`: Optional semver bounds checked against the running bot version.
- `endUserDataStatement`: Optional privacy statement describing stored user data.

---

## 3. `defineModule()` & Lifecycle

```ts
import { defineModule, createScopedDataStore } from "@lumi/module-kit";
import { makeSuccessCard, ephemeralCard } from "@lumi/ui";
import { PermissionFlagsBits } from "discord.js";

export default defineModule({
  name: "example",
  displayName: "Example",
  emoji: "✨",
  description: "Example module",
  version: "1.0.0",
  config: null,
  commands: [
    {
      name: "example",
      description: "Run example action",
      guildOnly: true,
      botPermissions: [PermissionFlagsBits.ManageMessages],
      userPermissions: [PermissionFlagsBits.ManageGuild],
      async execute(interaction, ctx) {
        const card = makeSuccessCard({
          title: "Done",
          description: "Action completed.",
        });
        await interaction.reply(ephemeralCard(card));
      },
    },
  ],
  components: [],
  rpcRoutes: [],
  listeners: [],
  tasks: [],
  async onLoad(services) {
    return [];
  },
  async onReady(services) {},
  async onCommandError(error, interaction, services) {
    return false;
  },
  async onUnload() {},
});
```

---

## 4. Non-Negotiable Engineering Rules

1. **Components V2 UI Only (`@lumi/ui`)**: Never import `EmbedBuilder` or pass `embeds:` to Discord API calls. Always use `makeCard`, `makeInfoCard`, `makeSuccessCard`, `makeErrorCard`, `makeWarningCard`, and `ephemeralCard()`.
2. **Declarative Permission Preconditions**: Declare `botPermissions` and `userPermissions` on `CommandDefinition` so `dispatch.ts` and `prefix.ts` reject missing permissions before execution with clear permission names.
3. **Role Hierarchy Enforcement**: Whenever a command or admin action assigns or modifies a role, verify **both** bot hierarchy (`canManageRole` from `@lumi/module-kit`, or `canBotManageGuildRole` from `modules/shared/roles.ts`) and actor hierarchy (`canActorManageGuildRole` / `canManageGuildRole` from `modules/shared/roles.ts`).
4. **No `enabled` Dual-Tracking**: Never add `enabled: z.boolean()` to module config schemas. Guild enablement is stored solely in the `GuildModule` table and enforced by the module runtime.
5. **Decoupled Admin Panels & Declarative Components**: Put interactive admin panel builders, buttons, and modal handlers in `modules/<category>/<name>/admin.ts` (or `components` on `ModuleDefinition`), not in `src/admin/panel/`.
6. **GDPR `dataLifecycle`**: Any module persisting user-scoped state in PostgreSQL or Redis must implement `dataLifecycle: { exportUserData, deleteUserData }`.
7. **Concurrency, SSRF & ReDoS Hardening**: Use `tryWithLock` from `@lumi/module-kit` (with positive finite `ttlMs`) for multi-step mutations, `safeFetchImage` from `@lumi/module-kit` for external image fetches, and `compileSafeRegex` / `safeRegexTest` from `modules/shared/regex.ts` for user-supplied regexes. See **[Security & Moderation Hardening](./security-and-moderation.md)**.
