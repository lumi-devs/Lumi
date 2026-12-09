# Role Menus

Module `role-menus` in `modules/role-menus/menu/`.

Role menus let members claim roles for themselves from a posted message.
Staff create a group, attach roles, choose a selection mode, and publish the
group as buttons, a string select, or emoji reactions.

## Configuration

Stored per guild under the `role-menus` key (the manifest sets
`configKey`). Settings are edited from `/config role-menus` or
`/lumi` → Modules → Role Menus.

| Key                          | Type   | Default    | Purpose                                      |
| ---------------------------- | ------ | ---------- | -------------------------------------------- |
| `defaultMode`                | select | `multiple` | Mode for newly created groups                |
| `defaultRequireOne`          | bool   | `false`    | Require at least one menu role by default    |
| `defaultAutoToggle`          | bool   | `true`     | Toggle held roles off by default             |
| `defaultMaxSelections`       | number | `0`        | Default cap; `0` means unlimited             |
| `defaultTempDurationSeconds` | number | `0`        | Default temporary duration; `0` is permanent |
| `maxOptionsPerGroup`         | number | `25`       | Upper bound for roles in one group           |

The module is enabled per guild. Disabling it stops the `,role-menu`
(`,rolemenu`) prefix command and menu components for that guild. Expired
temporary roles are still swept after the module is disabled so roles do not
leak.

## Management

Authoring runs through the prefix command `,role-menu` / `,rolemenu`, which is
the only management surface; the module registers no bespoke `/config` panel.
Group and option settings are also rendered in the generic `/lumi`
module-settings panel from `manifest.json` `configFields`. The command
definition is **prefix-only**; no `/role-menu` slash command is registered.

The prefix command remains available as `,role-menu` or `,rolemenu`. Every
subcommand requires **Manage Server** or the `rolemenu.manage` permit.

| Command                    | Behavior                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `,role-menu create`        | Create a group with name, description, mode, require-one, auto-toggle, max selections, and temporary duration |
| `,role-menu edit`          | Change a group's name, description, or selection settings                                                     |
| `,role-menu delete`        | Delete a group, its posted messages, options, and temporary-role records                                      |
| `,role-menu add-option`    | Add a role with an optional label, emoji, and description                                                     |
| `,role-menu remove-option` | Remove a role from a group                                                                                    |
| `,role-menu post`          | Publish a group as buttons or a select menu                                                                   |
| `,role-menu reactions`     | Bind a group to emoji reactions on an existing message, or post a legend card and add the reactions           |
| `,role-menu reaction-clear` | Remove a group's reaction bindings and the bot's reactions                                                   |
| `,role-menu list`          | List groups with mode, option count, and temporary settings                                                   |
| `,role-menu refresh`       | Re-render a group's posted messages and reaction bindings                                                     |

Group options support autocomplete. Temporary durations are expressed in
seconds and are capped at 30 days (`2,592,000`). A max selection of `0` and a
temporary duration of `0` mean unlimited and permanent respectively. Command
replies quote the guild's resolved prefix, so hints always match the prefix the
caller actually typed.

## Selection Behavior

- Buttons are **toggles**: pressing a held role's button removes it (when
  `autoToggle` is on), pressing another button adds that role.
- Selects are **absolute sets**: the submitted values are the roles the member
  wants, so a member who already holds a role keeps it by leaving it selected
  and drops every unselected role.
- `single` mode keeps at most one role from the group. Choosing a different
  role swaps the old role out.
- `multiple` mode allows any number of roles up to `maxSelections`.
- `requireOne` rejects a selection that would leave the member with zero roles
  from the group.
- Max-selection violations are rejected as a whole; no partial role changes are
  applied.
- Selecting a role that is already held refreshes its temporary expiry instead
  of removing it.
- Menus reply with ephemeral Components V2 cards. Select submissions answer with
  the member's current selection marked as `default` in the menu, so the next
  adjustment starts from what they actually hold; a select without `requireOne`
  uses `minValues: 0` so an empty submission clears the group's roles.
- Role grants and removals check bot **Manage Roles**, role position, managed
  roles, the server owner, and member hierarchy before changing anything.
- Plans are computed and applied under `withTryKeyLock` (`@lumi/module-kit`)
  keyed by guild, member, and group, so concurrent clicks cannot apply two plans
  from the same stale role snapshot. A busy lock returns a retry message without
  mutating roles.
- Removals and grants are issued as one array-form `roles.remove` and one
  array-form `roles.add` call, so a plan costs two REST requests regardless of
  size. A failed grant re-adds the roles that were just removed and reports the
  partial outcome instead of leaving the member half-applied.

## Menu Styles

- **Buttons**: Components V2 card with up to 25 buttons across five action rows.
- **Select**: Components V2 card with one string select holding up to 25 options.
- **Reactions**: emoji bindings on a posted message, or a bot-posted legend card.

Custom IDs are prefixed with `lumi:rolemenu` and include the group ID. Button
IDs also include the option ID. Reaction menus do not use custom IDs; they match
the message ID and the normalized emoji key stored in `module_data`.

## Reaction Roles

`,role-menu reactions group:<group> [message] [channel]` binds each option's
emoji to the group. Every option must have an emoji, and two options in the same
group cannot share one. With no `message`, the bot posts a Components V2 legend
card and reacts to it; with a message ID or link, it reacts to that existing
message and leaves its content untouched. `reaction-clear` removes the bindings
and the bot's reactions (and deletes a legend card the bot created).

- Adding a reaction grants the option's role. Removing the reaction takes it
  back. Reaction changes reuse the same selection planner as buttons/selects:
  `single` groups swap the held role for the new one, while `multiple` groups
  apply `maxSelections` and `requireOne`.
- Bot reactions are ignored, as are reactions outside a guild.
- Custom emoji are matched by ID, so `<:name:id>` and `<a:name:id>` work even
  when the emoji is renamed; unicode emoji are matched by their rendered value.
- A deleted role, deleted message, removed option, or deleted group prunes its
  binding lazily. A permission failure is logged once per guild, message, role,
  and action per hour, then suppressed.
- A `*/10 * * * *` sweep verifies stored bindings against live messages and
  roles, removes stale reactions, and drops bindings whose message or group is
  gone. Refresh also re-syncs a group's reaction bindings after role changes.
- Reaction bindings live in `module_data` under the `role-menus` module in the
  guild scope, keyed `reaction:<messageId>`. They reference the existing group
  and option IDs, so there is no second role-menu data model.

## Temporary Roles

When a group has `tempDurationSeconds`, every successful add records a row in
`role_menu_temp_roles` with an expiry, the `groupId`, and the `optionId` that
granted it. This includes roles granted through buttons, selects, and reactions.
Rows are written only after the Discord role calls succeed, so a failed plan
never claims an expiry the member does not have. Re-selecting a held temporary
role extends its expiry. Removing the role or removing the option clears its
record.

A `*/1 * * * *` task takes the same `role-menu:{guild}:{user}:{group}` lock as
live selections, skips a row whose lock is busy (it retries on the next minute),
then claims the expired row by deleting it conditionally and removes the role
from the member. Missing guilds, members, roles, or permission errors are logged
and the row stays cleaned up so the sweep cannot loop forever.

## Database Tables

- `role_menu_groups` (`RoleMenuGroup`) - guild, name, description, mode,
  `require_one`, `auto_toggle`, `max_selections`, `temp_duration_seconds`
- `role_menu_options` (`RoleMenuOption`) - group, role, label, emoji,
  description, position
- `role_menu_messages` (`RoleMenuMessage`) - guild, group, channel, message,
  style (`buttons`, `select`)
- `role_menu_temp_roles` (`RoleMenuTempRole`) - guild, user, role, group,
  option, expiry

Deleting a group cascades its options and message records. Deleting or removing
an option also removes temporary-role tracking for that role, and removes the
matching reaction binding.

Reaction bindings are not a Prisma table. They are `module_data` rows under the
`role-menus` module in the guild scope, keyed `reaction:<messageId>`, and they
reference the existing group/option records.

## Tests

- `modules/role-menus/menu/tests/ids.test.ts` — custom-ID round-trips and
  malformed ID rejection.
- `modules/role-menus/menu/tests/emoji.test.ts` — custom, animated, and unicode
  emoji normalization.
- `modules/role-menus/menu/tests/reaction-roles.test.ts` — grant/remove,
  unique-set swaps, bot and DM ignores, stale role/group/message pruning.

Run with:

```sh
nix develop --command bunx vitest run modules/role-menus
```

## Permissions

- Authoring: **Manage Server**, **Administrator**, or `rolemenu.manage`
  (including `*` and `admin.*` grants).
- Members do not need a permit to use posted menus; they can only change roles
  that the menu exposes.
- The bot needs **Manage Roles** with a role above every menu role it assigns.
- Reaction menus also need **Add Reactions** and read access to the bound
  channel.
- `/lumi` permission checks still apply to module settings.
