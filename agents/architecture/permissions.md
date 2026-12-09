# Permits and access control

Code: `packages/permits/src/`.
Panel: `src/admin/panel/PermitPanel.ts` (`/lumi` → Permissions → Open
Permit Panel). Commands: `/permit create`, `/permit explain`.
`/lumi` and `/permit` require **Manage Server** or an `admin.*`/`*` permit for
both slash and prefix use. Permit-only holders can see and run the slash
commands because no Discord default permission hides them.
By default the resolver's manager tier treats Discord `Administrator` or
`ManageGuild` as an allow. Setting the guild setting `enforcePermits` to `true`
disables that bypass, so managers need a real permit like everyone else.

## Built-in permits

Built-in permits are created with fixed guild numbers:

| #   | Name          | Nodes     | Security whitelist                                        |
| --- | ------------- | --------- | --------------------------------------------------------- |
| 1   | Extra Owner   | `*`       | `security.total`, `security.antinuke`, `security.automod` |
| 2   | Trusted Admin | `admin.*` | none                                                      |

Custom permits always receive number 3 or higher. Only bot owners can create,
edit, assign, or delete a permit containing `*` or any security whitelist scope;
guild Extra Owner holders cannot create another Extra Owner. The repository
enforces this rule, so a hidden UI control is not the only barrier. Built-in
permits cannot be edited, deleted, moved, or assigned to roles/channels (users
only).

## Evaluation

`@lumi/permits` exposes one gate: `hasPermitAccess(services, actor, node,
{ memberPermissions })`. It resolves `enforcePermits` itself, strips the
`@everyone` role id from the actor's role list, forwards `memberPermissions`
(required, never a Discord cache lookup), and turns a thrown evaluator error into
a deny with a warning. `hasAdminAccess` is the same gate for `admin.*`. No module
re-implements this check.

`evaluatePermit(options, container)` resolves one node (`mod.ban`, `admin.*`)
for one user, channel, and member. Tiers run in this order and the first
decisive tier wins:

1. **owner** — `OWNER_IDS`, Discord application owner(s) (auto-detected via `setApplicationOwnerIds`), or the guild owner. Always allows.
2. **manager** — `Administrator` or `ManageGuild` when `enforcePermits` is off.
3. **custom:user** — permits assigned to the user.
4. **custom:channel** — permits assigned to the current channel.
5. **custom:role:<id>** — permits assigned to each role, in cache order.

A tier is `allow`, `deny`, or `pass`. Deny is checked before grant inside one
rule bucket. Custom tiers are walked in chain order and the first decisive tier
wins; later tiers are still rendered for Explain Check.

`PermitRepository.explainPermitNodes` evaluates a whole node catalog from one
permit-chain fetch. Single-node checks use `evaluatePermit`.

## Quarantine

While a member is quarantined (Redis `lumi:mod:<guild>:quarantine:<user>`),
custom tiers are still explained but never decide. This matches Lumi v1:
quarantine suspends custom grants.

## Node matching

`evaluateNodeMatch(granted, required)`:

- `*` matches everything.
- `mod.*` matches `mod` and `mod.ban`, but not `modular.ban`.
- Otherwise the strings must match exactly.
- Empty nodes never match.

## Storage and cache

- `permit` rows hold a guild-local `number`, name, a node list, polarity
  (`Grant` or `Deny`), priority `position`, optional
  expiry/schedule/conditions, security `whitelistScopes`, and a `builtin` flag.
  The global `id` remains the storage key; `number` is the visible per-guild
  label. New custom permits take the smallest free number from 3 upward, so
  deleting a permit reuses its number. Numbers 1 and 2 are reserved for the two
  built-ins.
- `permitAssignment` rows target user, role, or channel and may carry their own
  expiry. Built-in permits only accept user assignments.
- Built-in permits are seeded on guild join and ready backfill. Never seed them
  from a read path.
- Only bot owners (`OWNER_IDS`) can create, edit, assign, or delete a permit
  containing `*` or a security whitelist scope. The repository rejects the
  mutation unless the caller passes `privileged: true` after proving bot
  ownership, and unknown whitelist scopes are rejected. Guild `Extra Owner`
  holders cannot create another Extra Owner.
- Every mutating repository method takes `guildId` and scopes its write with it;
  a permit id from another guild can never be read or written.
- The permit chain is cached per guild in the `permits` cache namespace (60 s)
  and invalidated by exact key on every mutation. Evaluation adds at most one
  Redis round-trip (`quarantine`) on a warm path.
- Add-on management is separate from admin-panel access: it requires a bot owner
  (`OWNER_IDS`). `Extra Owner` (`*`) and `Trusted Admin` (`admin.*`) can open the
  hub but cannot add repositories, install modules, or change updates.
- Expired permits and expired assignments are ignored, as are permits whose
  schedule, timezone, or conditions do not match the evaluation time and context.

## Security whitelist scopes

`whitelistScopes` lets a permit bypass security systems without granting an
arbitrary `*` node. `security.total` covers every security scope;
`security.antinuke` and `security.automod` cover one subsystem. `hasPermitAccess`
falls back to `PermitRepository.hasWhitelistScope` for nodes such as
`security.antinuke.bypass` and `automod.bypass`, so a permit holding a scope
bypasses that subsystem even when its nodes do not name the bypass node. A
quarantined member never receives whitelist scopes. Custom permits can add scopes
through the edit dialog or the dashboard.

## Panel

`/lumi` → Permissions lists permits by guild number, opens details, creates
permits, assigns users, roles, and channels, revokes assignments, and explains
permissions. Built-in permits only accept user assignments.
Create, Explain, and Assign use Components V2 selects instead of modals; Create
also opens a name modal, and Edit remains a modal. One permit holds every
selected node. Explain selects a member and evaluates every catalog node at
once, grouping the results into allowed, denied, and no-explicit-permit lists.

Selection state is held in memory per panel message and invoking user. Every
selection re-renders the card in place. Panels have no close buttons; if one is
added, it must delete the message rather than edit it. Panels are ephemeral and
require **Manage Server** or an `admin.*`/`*` permit to interact with.
`/lumi` → Settings includes the **Enforce Permits** toggle for the
`enforcePermits` guild setting.
`/permit create` and `/permit explain` expose the same operations without the
hub, with node autocomplete from built-ins, modules, and existing custom nodes.
Create accepts a comma-separated node list for one permit. `/permit explain`
accepts one node or, when the node is omitted, runs the full catalog check. It
also accepts an optional channel for channel-scoped rules.

## Adding a command

Set `.setDefaultMemberPermissions(...)` for Discord access; prefix dispatch
enforces the same `default_member_permissions` value as slash commands. Set
`requiredPermit` on module commands so the permit node catalog and `/permit`
autocomplete include their nodes.

## Bot Member Permission & Hierarchy Checks

Do not rely on synchronous `guild.members.me` alone for Discord permission or
role-hierarchy checks (`nick`, `quarantine`, `role-menus`, `backup` restore,
`reminders`, `audio` bitrate). In large or uncached guilds
`guild.members.me` can be `null`, which causes `!me?.permissions.has(...)` to
falsely report missing permissions. Always resolve the bot member with
`botMember(guild)` (`modules/shared/roles.ts`) or `resolveBotMember(guild)`
(`@lumi/module-kit`), which fall back to `guild.members.fetchMe()`.
