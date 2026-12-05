---
last_mapped_commit: 4d34c808ec87eb592f64d289fabefa15995b0c56
last_mapped_at: 2026-11-30
---

# Coding Conventions

**Analysis Date:** 2026-11-30

## Naming Patterns

**Files:**

- TypeScript modules and services: `camelCase.ts` (e.g., `dispatch.ts`, `commandGuards.ts`, `rpcRouter.ts`)
- Component classes and UI panels: `PascalCase.ts` (e.g., `HubPanel.ts`, `PermitPanel.ts`, `ModuleManager.ts`)
- Unit and integration tests: `kebab-case.test.ts` (e.g., `command-sync.test.ts`, `scoped-data.test.ts`)
- Manifest and configuration files: `kebab-case.json` or lowercase (e.g., `manifest.json`, `biome.json`)

**Functions:**

- Action and command handlers: `camelCase` starting with a verb (e.g., `handleSlashCommand`, `resolveGuild`, `createScopedDataStore`)
- Guard functions: `camelCase` starting with `is`, `has`, or `can` (e.g., `isSnowflake`, `canManageMember`, `hasPermitAccess`)
- Builder and factory functions: `camelCase` prefixed with `make` or `create` (e.g., `makeCard`, `makeErrorCard`, `createLogger`)

**Variables:**

- Local variables and parameters: `camelCase` (e.g., `guildId`, `targetRole`, `invalidationKey`)
- Global constants and enums: `SCREAMING_SNAKE_CASE` (e.g., `DEFAULT_PREFIX`, `PERMIT_EXPIRATION_LIMIT`)
- Immutable collections or maps: `camelCase` or `SCREAMING_SNAKE_CASE` depending on scope.

**Types & Interfaces:**

- Types, Interfaces, Enums: `PascalCase` (e.g., `CommandDefinition`, `ModuleServices`, `ScopedDataStore`, `Polarity`)
- Generics: Single uppercase letter `T`, `V`, `K` or descriptive `PascalCase` prefixed with `T` (e.g., `TData`)

## Code Style

**Formatting:**

- Tool: Prettier 3.10.1 (`package.json`)
- Rules: 2 spaces indentation, double quotes, semicolons enabled, trailing commas where valid in ES2022.

**Linting:**

- Tool: Biome 2.6.9 (`biome.json`)
- Preset: `recommended`
- Strictness:
  - `noExplicitAny: "error"` (banned outside tests; use `unknown` and narrow)
  - `noNonNullAssertion: "off"`
  - `noRestrictedImports: "error"` in `modules/**/*.ts` blocking direct `@prisma/client`, `@lumi/db`, `@lumi/cache`, `@lumi/redis`, `ioredis`.

## Import Organization

**Order:**

1. Built-in Node/Bun modules (`node:path`, `node:fs`, `node:crypto`)
2. External third-party packages (`discord.js`, `ioredis`, `zod`, `vitest`)
3. Workspace packages (`@lumi/foundation`, `@lumi/module-kit`, `@lumi/cache`, `@lumi/ui`, `@lumi/db`)
4. Internal relative imports (`./data.js`, `../core/dispatch.js`)

**Path Aliases:**

- Defined in root `tsconfig.json` and mirrored in `vitest.config.ts`:
  - `@lumi/core`: `./src/core`
  - `@lumi/admin`: `./src/admin`
  - `@lumi/<package>`: `./packages/<package>/src`
- Note: Always use explicit `.ts` or `.js` extensions on relative imports per ESM standards (`import { foo } from "./foo.js"`).
- Always use `import type` for type-only imports (`verbatimModuleSyntax: true`).

## Error Handling

**Patterns:**

- **Expected domain errors:** Thrown as standard `Error` with user-friendly descriptions and formatted using `@lumi/ui` cards:
  ```typescript
  if (!member) {
    throw new Error("Target member could not be found in this server.");
  }
  ```
- **Interaction error replies:** Caught by the central dispatch pipeline in `src/core/dispatch.ts` and formatted using `makeErrorCard(error.message)` with `MessageFlags.IsComponentsV2`.
- **Discord REST Errors:** Normalized in `src/core/errors.ts` to convert raw HTTP/Discord error codes (e.g., `50013 Missing Permissions`, `10008 Unknown Message`) into clear messages.
- **Never swallow errors:** Unhandled exceptions must be logged with full structured metadata; empty `catch {}` blocks are strictly forbidden.

## Logging

**Framework:**

- Structured JSON logging via Pino (`@lumi/foundation` via `createLogger({ name })`).

**Patterns:**

- Always pass a structured object first, followed by a constant message string:
  ```typescript
  logger.info(
    { guildId, module: "leveling", userId },
    "Level up reward assigned",
  );
  logger.error(
    { err, guildId, command: interaction.commandName },
    "Command execution failed",
  );
  ```
- Never concatenate strings in log messages (`logger.info("guild " + id + " error")` is forbidden).
- Never log sensitive credentials, raw tokens, or private user passwords.

## Comments

**When to Comment:**

- Explain _why_ an architectural tradeoff or non-obvious workaround exists, never _what_ the code does.
- Document safety invariants, concurrent race condition protections, and permission hierarchy assumptions.

**JSDoc/TSDoc:**

- Used on exported public APIs in `@lumi/module-kit`, `@lumi/cache`, `@lumi/db`, and `@lumi/ui`.
- Detail function parameters, returned promises, and potential thrown exceptions.

## Function Design

**Size:**

- Single Responsibility Principle: Functions should be concise and focused on one task. Large command executions should delegate parsing, validation, and execution to distinct helper functions.

**Parameters:**

- Prefer a single readonly options/context object for functions accepting more than 2 parameters:
  ```typescript
  export async function executeModerationAction(options: {
    readonly guild: Guild;
    readonly target: GuildMember;
    readonly actor: GuildMember;
    readonly reason: string;
    readonly durationMs?: number;
  }): Promise<ModerationCase>;
  ```

**Return Values:**

- Explicit return types on all exported functions.
- Async functions must explicitly declare `Promise<T>`.

## Module Design

**Exports:**

- Named exports preferred throughout the monorepo; default exports reserved only for SvelteKit page endpoints and module manifest entries where required by the loader.

**Barrel Files:**

- Used cleanly at package roots (`packages/*/src/index.ts`) to define public workspace contracts. Avoid internal circular barrel re-exports.

---

_Convention analysis: 2026-11-30_
