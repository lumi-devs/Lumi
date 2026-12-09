# Commands and dispatch

Commands come from two sources:

- Built-ins: `createPingCommand()`, `createAboutCommand()`, `createHelpCommand()`,
  `createAdminCommand()`, `createCommandPolicyCommand()`, the owner commands, and
  the `moduleCommands` registry (`/lumi`, `/config`, `/permit`) in
  `src/admin/commands/index.ts`.
- Module commands: the `commands` array returned by `defineModule` in each module.

Slash and prefix commands share the same definitions. The default prefix is `,`
and each guild can override it in `/lumi` → Settings. Mentioning the bot also
works as a prefix. Set `prefixOnly: true` on a command definition to keep it
usable from the prefix dispatcher while excluding it from slash registration and
the slash command sync payload. Administrative actions live inside panels rather
than one command per action; `/permit` exists for scripted create/explain flows.

## Built-in vs module

- Built-in command: `module: null`. Always registered, always runnable, cannot be
  disabled or removed.
- Module command: `module: "<name>"`. Registered while the module is loaded and
  gated per guild at dispatch time.

`/ping` renders a Components V2 card with shard pagination (`◀️` / `▶️`),
per-shard latency and uptime, CPU/RAM, guild and member counts, cache hit ratio,
and database latency. The current page and the sampled database latency live in
the button custom ids (`ping:p:<page>:<dbMs>`), so paging is stateless across
replicas and never queries the database.

`/about` opens one stats card: the online badge and tagline, then Instance,
Performance, and Stack sections, with Source Code, Docs, Invite, and Setup Guide
links. It is available as both `/about` and `,about`.

`/help` renders a browsable catalogue instead of a command dump:

- a summary card with the enabled and total module count, category count, and
  the guild prefix;
- one category card per page with up to 3 modules, each row carrying the module
  emoji (or `○` when the module is disabled), a one-line purpose, and an
  **Open** button; pages stay inside Discord's 40-component message budget;
- an **Open** button swaps the message for that module's command card (5 per
  page, back button to the catalogue).

## Command sync

`src/core/commandSync.ts` keeps slash registration idempotent at fleet scale:

- Guild commands are registered only by the shard that owns the guild
  (`client.shard.ids` plus `guild.shardId`).
- The stale global command set is cleared only by cluster `0` when it owns shard
  `0`; every other replica leaves it alone.
- Guild and global writes take short-TTL Redis locks
  (`lumi:command-sync:guild:<id>`, `lumi:command-sync:global`), so a restart or
  reconnect cannot start a duplicate registration storm.

- Payloads are capped at Discord's 100-command limit, and `syncAll()` logs an
  owned/skipped/registered/failed summary.

`/admin` is the admin-only counterpart. It lists every gated command the caller
can actually run: `requiresAdmin`, `requiredPermit`, and owner-only commands
(for bot owners). It is not permission locked, so custom-permit holders can see
their own commands, and it filters with the same permit checks as dispatch. Rows
show the invocation, module, description, and the requirement. Owner commands
are hidden from the slash list (`prefixOnly`) and appear only in `/admin` for
bot owners, with their prefix invocation. Page ids are `admin:page:prev|next:<n>`;
`handleAdminComponent` in `src/core/admin.ts` runs before module component
handlers.

Catalogue state lives in the custom ids: `help:page:<n>`,
`help:page:prev|next:<n>`, `help:goto` (category select values are page
indexes), `help:open:<module>:<cataloguePage>`, and
`help:commands:<module>:<cataloguePage>:<prev|next>:<n>`. `handleHelpComponent`
in `src/core/help.ts` runs inside `dispatch.ts` after the admin hub and before
the composed `/lumi`/owner hook, so the catalogue works for members without
panel access.

`/lumi` opens the guild control hub with Overview, Modules, Settings,
Permissions, and Add-ons tabs. It replies ephemerally and has no close button.
Its `lumi:` components are routed through `HubPanel.handleInteraction`, which
also hosts the module detail/settings views and the Add-ons views. Permit actions
use the `permit_` panel routed in the same dispatcher. `/lumi` requires **Manage
Server** or an `admin.*`/`*` permit for slash and prefix use. The slash command is
visible to everyone so permit holders without Discord administrative roles can
open it.

Module settings pages are `settingsCard`s: one config category per page with the
group name as the section label, current values rendered as the row value, and a
persistent action row (settings group select, pager, Reset, Enable/Disable, Back).
Paging ids are `lumi:modpage:<module>:prev|next:<n>`, and Reset routes through a
danger `confirmCard` (`lumi:modresetdo:<module>:<page>`) so no setting is wiped
without a second click. The Add-ons tab follows the same grammar; destructive
actions (Uninstall, Remove repository) render a danger `confirmCard` with Cancel
first and the consequence spelled out, and the list summarises blocked and
advisory counts from `AddonManager.listFindings()`.

`/permit create` and `/permit explain` provide direct permit workflows without
opening the hub. Create accepts a comma-separated node list and stores all nodes
on one permit; its node option autocompletes from built-in, module, and existing
custom nodes. `/permit explain` checks every node when its node option is
omitted. `/permit` requires **Manage Server** or an `admin.*`/`*` permit.

`/config module:<module>` opens a module's settings panel ephemerally from any
server. The module option autocompletes loaded modules. It requires
**Manage Server** or an `admin.*`/`*` permit. Use it for modules whose settings
have no prefix command (for example `mod` locks), and for the full
autorole, voice-role, and role-menu management panels.

`/tempvc` opens the control panel for the caller's temporary voice channel. Staff
generator management and module defaults are reachable through the `panel`
option (`Admin generators`, `Module settings`). Generator channels can also be
added, renamed, limited, and removed from `/lumi` → Modules → Temporary Voice →
Generators.

## Definition

```ts
export const exampleCommand: CommandDefinition = {
  data: new SlashCommandBuilder()
    .setName("example")
    .setDescription("Run an example action."),
  async execute(interaction, services) {
    await interaction.reply(
      makeInfoCard("Example", "This is a Components V2 card."),
    );
  },
};
```

Every user-facing reply must be a card from `@lumi/ui`. Do not use embeds,
`content`, or `ephemeral: true`; use `ephemeralCard(card)` instead.

## Dispatch order

Interaction dispatch is in `src/core/dispatch.ts`:

1. Look up the slash command.
2. Reject unknown commands with an ephemeral error card.
3. Apply guild command policy first: ignored channels, then `commands.disabled`
   and per-channel entries. Prefix rejections stay silent unless
   `commands.silent` is false; slash rejections use an ephemeral card. Admin and
   owner commands skip the disable check, and bot/guild owners skip both rules.
4. For module commands, reject DMs as Server Only, then check
   `moduleLoader.isEnabled(guildId, module)` (the module's own effective enabled
   state from `GuildModule`), the panic module lock, and — when the `panic`
   module is enabled and a lockdown is active — refuse mutating commands for
   everyone except the guild owner, bot owners, and `/panic` itself.
5. Reject `ownerOnly` commands for non-owners and `guildOnly` commands in DMs.
6. For `requiresAdmin` commands, check **Manage Server** or an `admin.*`/`*`
   permit; for `requiredPermit`, evaluate the node.
7. Check Discord's `default_member_permissions` (prefix only), `userPermissions`,
   and `botPermissions`.
8. Acquire the declared `concurrency` slot (a Redis counter, TTL from
   `timeoutMs`, released when the run finishes or the cooldown rejects it), then
   apply `cooldownSeconds`.
9. Run `execute`, then record command metrics.
10. On failure, reply with an ephemeral error card.

`findMissingPermissions` reports nothing for a member holding **Administrator**,
so `botPermissions`/`userPermissions` never block an administrator.

Prefix dispatch runs from `messageCreate`. It resolves the guild prefix (or a
bot mention), looks up the same command registry, checks the module switch,
`requiresAdmin`, and the command's `default_member_permissions`, then builds a
synthetic chat-input interaction for the existing command body. This keeps one
implementation per command. Prefix option parsing fills the subcommand's options
with positional values in declaration order. A positional token that cannot fill
a user, role, or channel option (no mention and no snowflake) moves on to the
next option, so `.snipe 2` sets `index` and `.snipe #general 2` sets both.

## Command and channel policy

`runCommandGuards` enforces guild policy for slash, prefix, and
component dispatch. Policy lives in `Guild.settings` (no schema change) and is
read on every invocation through `ConfigService`, so module unload/reload never
leaves a cached command snapshot behind.

- `commands.disabled` — exact command names plus `<module>.*` wildcards; `core.*`
  covers built-ins. Built-in commands belong to `core`; module commands belong to
  their module name. Aliases resolve to the canonical command first.
- `commands.channels` — `{ channelId: string[] }` with the same entries, applied
  only inside that channel.
- `commands.silent` — when true (the default), prefix commands that are disabled
  are ignored silently; when false they reply with a disabled-command card.
- `channels.ignored` — channel ids where every non-owner command is ignored.
  Prefix commands stay silent; slash commands reply with a short ephemeral card.
- `channels.ignoredCategories` — channel kinds such as `threads`, `forum`,
  `voice`, `stage`, `announcement`, or `category`.
- `channels.autoDeleteResponses` — seconds (0 = off, max 86400) before the bot
  deletes its own command response and interaction follow-ups. Deletion is
  skipped in modlog (`security.logChannelId`, `logChannels.*`), verification
  (`verification.verificationChannelId`), ticket (`tickets.transcriptChannelId`,
  `tickets.slaStaffChannelId`, and ticket threads while `tickets` is enabled),
  and any storage channel that is already gone. Timers go through the bounded
  `BoundedResponseScheduler`, which drops work past its capacity instead of
  growing without limit.

Admin (`requiresAdmin`) and owner (`ownerOnly`) commands can never be disabled.
Bot owners and the guild owner bypass disable and ignored-channel rules.
`/command-policy` (`disable`, `enable`, `list`, `channel disable`,
`channel enable`, `ignore`, `unignore`, `auto-delete`, `silent`) manages the
policy with **Manage Guild** and remains protected from disabling. It validates
`disable` targets against the live `CommandRegistry`, canonicalises aliases,
refuses protected commands, and reports disabled entries whose module is no
longer loaded as stale; `enable` can clear those stale entries. The command
autocompletes disableable commands and module groups.

Module `interactionCreate` listeners are normal Discord listeners attached by the
loader; they run independently of the dispatcher. Within `handleComponent` the
order is: built-in `ping:` handlers, `admin:` pagination, the `help:` catalogue,
the composed hook (`owner:` confirmations, then `lumi:` hub), registered module
components, and finally the `permit_` panel. Each handler ignores custom IDs it
does not own.

## Service bags

`CommandDefinition<S = ModuleServices>` is generic over the bag its `execute` and
`autocomplete` receive. Module commands use `ModuleServices`; built-in commands
use `BuiltinCommandDefinition = CommandDefinition<BotServices>` from
`src/core/modules.ts`. `CommandRegistry` stores a discriminated union on
`module`, and dispatch/prefix choose the bag after narrowing on
`command.module === null`.

- Module commands receive `client`, `permits`, `config` (a `ModuleConfigAccess`),
  `moduleConfig`, `ui`, `scheduler`, `observability`, `modules`, `discord`,
  `db`, `locks`, `data`, and an optional `moduleName`. They never receive
  `prisma`, `redis`, or the raw cache client; persistence goes through
  `services.db`.
- Built-in commands receive the wide `BotServices` assembled in `src/index.ts`
  (`client`, `redis`, `prisma`, `db`, `configService`, `permits`, `scheduler`,
  `moduleLoader`, `moduleManager`, `addons`, `moduleConfig`, `modules`, `ui`,
  `discord`, `observability`).

`servicesForModule()` in `src/core/modules.ts` is the only projection between the
two. Static built-ins that need process handles are factories closed over them,
e.g. `createAboutCommand({ client, prisma, redis, clusterRegistry, moduleLoader })`. See
[services.md](./services.md) for the full contract.
