# admin-panel — Discord admin panel (`/lumi`, permits, module config, addons)

Scope: `src/admin/**` (`panel/*.ts`, `panel/permit/**`, `panel/roles/**`, `permits/**`, `commands/**`, `index.ts`) + cross-checks in `src/core/{modules,dispatch,commandGuards,ConfigService}.ts`, `packages/module-{runtime,kit}`, `packages/ui`, the four `modules/*/admin.ts`, `apps/dashboard` config/permit routes | Files: 39 | LOC: 6122

## Summary (max 6 bullets)

- `src/admin/panel/` is not a delegating router: it holds a complete moderation-escalation editor, the entire permit CRUD UI, addon management, and a roles-module UI kit — all business logic that the invariant says belongs in `modules/<cat>/<mod>/admin.ts`.
- The module-admin federation is dead on arrival: no module definition ever sets `admin:`, so `AdminRegistry.moduleAdmins` is never populated, yet 3,217 LOC of module `admin.ts` still import from `src/admin/panel/roles/`. Deletion: ~3.4k LOC plus the traversal loops.
- The panel's `enabled` special-case writes `GuildModule` while 12+ modules gate on `settings.<mod>.enabled`, so "Enable" in the panel yields a module that silently does nothing.
- `multi-string` config fields (automod, join-gate) are written as a bare string by the panel; the modules parse `z.array(z.string())` → config parse fails / edits lost.
- Two parallel UI stacks exist inside one panel (hand-rolled `pageRow` vs `@lumi/ui` `createPaginationRow`), and two list renderers for the same permit data; the dashboard is a third full copy of config forms + escalation editor.
- No customId is length-checked; the longest encodings exceed Discord's 100-char limit and break whole settings pages.

## Findings

### F1 — Delete the entire module-admin contribution federation (it is never populated)
- Severity: high
- Category: bloat
- Where: `src/admin/panel/registry.ts:7-21,34-36,43-53,55-79,81-105`; `packages/module-kit/src/index.ts:51-68`; `src/core/modules.ts:523-528,692-697`; `src/index.ts:254-255`; `src/admin/index.ts:5-9`
- Problem: `registerModuleAdmin` is only reachable from `ModuleHost` when `module.definition.admin` is set — no module in `modules/` sets an `admin:` key, so `moduleAdmins` is permanently empty. `AdminContribution` (the pre-`ModuleAdminDefinition` path) has no `register()` caller either. All three `handleAction`/`handleModal`/`getButtons` paths are dead, and three of them are O(n) loops over contributions on every panel click.
- Fix: Delete `AdminRegistry`, `AdminContribution`, `moduleServicesFor`, `admin.contribution` wiring in `ModuleHost`, `onAdminContribution` in `src/index.ts`, and the `@lumi/admin` re-exports. If per-module panel buttons are wanted later, expose them as a manifest-declared list of `{label, action}` and let `moduleSettings` render them — do not resurrect a registry that nothing feeds.
- Effort: S
- Confidence: high
- Dedupe-key: `admin-registry-dead-federation`

### F2 — Delete 3.2k LOC of unreachable `modules/*/admin.ts`
- Severity: high
- Category: bloat
- Where: `modules/roles/autorole/admin.ts` (538), `modules/roles/voiceroles/admin.ts` (636), `modules/role-menus/menu/admin.ts` (1143), `modules/utility/tempvc/admin.ts:630-1194`; `src/admin/panel/roles/{index,actions,modals,shared}.ts` (169)
- Problem: `handleAutoroleAction`, `handleVoiceRolesAction`, `handleRoleMenusAction` and their `*Modal` siblings have zero call sites (verified by repo-wide grep). `handleTempVcModuleAction`/`handleTempVcGeneratorModal`/`renderTempVc*` are likewise unreferenced — only `handleAdminInteraction` (`tempvc/admin.ts:254`) is live. Because nothing imports them, `src/admin/panel/roles/shared.ts` exists solely to be imported by dead code, and `roles/{actions,modals}.ts` are infinite recursions back into `adminRegistry`.
- Fix: Delete the three `admin.ts` files outright; keep `src/admin/panel/roles/` only if it is moved to `@lumi/module-kit` for live module use (it is not, today) — otherwise delete it too and strip the panel-specific helpers (`panelOptions`, `hubViews` types) it depends on. In `tempvc/admin.ts` delete everything except the live `handleAdminInteraction` and its direct deps.
- Effort: M
- Confidence: high
- Dedupe-key: `module-admin-ts-unreferenced`

### F3 — Panel "Enabled" row toggles `GuildModule` while modules gate on `settings.<mod>.enabled`
- Severity: critical
- Category: bug
- Where: `src/admin/panel/moduleSettings.ts:195-202,240-249,263-265`; `src/admin/panel/moduleActions.ts:128-159`; consumers e.g. `modules/security/automod/index.ts:52,326`, `modules/roles/autorole/store.ts:109`, `modules/security/join-gate/index.ts:113`
- Problem: ~12 manifests declare a `configFields[].key === "enabled"`. The panel special-cases that key: it renders the row from `moduleLoader.isEnabled()` and, on click, calls `moduleManager.enable/disable` — it never writes `settings.<configKey>.enabled`. Those modules then bail on `if (!config.enabled)`. Result: admin enables automod/join-gate/antinuke/reminders from `/lumi`, the panel shows "Enabled", and the module stays inert. `modreset` (writes `{}`) and `modtoggle` (hidden when an `enabled` field exists) have the same split.
- Fix: Remove `enabled` from every module's `configFields` and delete the special-cases at `moduleSettings.ts:195-202,240-249` and `moduleActions.ts:132-146`; make the toolbar toggle the only switch. Then change the 12 modules to stop reading `config.enabled`. Until manifests are fixed, the panel must write both — but the correct end state is `GuildModule` as the only truth (invariant 2).
- Effort: M
- Confidence: high
- Dedupe-key: `enabled-dual-source`

### F4 — `multi-string` fields are persisted as a string, not a string array
- Severity: high
- Category: bug
- Where: `src/admin/panel/moduleSettings.ts:50-80` (`formatValue`), `:82-97` (`isMulti`), `:418-445` (`parseFieldInput`); fields at `modules/security/automod/manifest.json:248-296`, `modules/security/join-gate/manifest.json:146`
- Problem: `parseFieldInput` splits only `multi-channel`/`multi-role`; `multi-string` falls through to `return value`, so `/lumi → automod → Filtered Terms` stores `"word, word2"`. Consumers parse `z.array(z.string())` (`automod/index.ts:76-81`), so `readTypedConfig` throws (or the caller falls back), and the filter list is silently discarded. `isMulti`/`isPickerField` also omit `multi-string`, so it gets a free-text modal instead of the per-line editor the dashboard uses.
- Fix: Add `multi-string` to `isMulti`, split on newlines/commas in `parseFieldInput`, and render one line per value in `formatValue`/`fieldModal` (Paragraph style). Add a panel test asserting the stored shape is `string[]`.
- Effort: S
- Confidence: high
- Dedupe-key: `multi-string-config-encode`

### F5 — Permit wizard state lives in a per-process Map
- Severity: high
- Category: bug
- Where: `src/admin/permits/flows.ts:27-66`; consumed by `src/admin/panel/PermitPanel.ts:147-162,186-199`
- Problem: create/assign/explain flows are keyed `${messageId}:${userId}` in a module-level `Map` capped at 5,000 entries. A multi-replica bot routes each interaction independently, so the "select nodes → choose polarity → submit" wizard loses its draft whenever a click lands on another replica, and the user is silently bounced to the main list (`activeCreateFlow`). It is also the only per-interaction state in the panel that is not Redis-backed.
- Fix: Move the flow to `services.data.global()/custom("permit-flow", ...)` with the same TTL, or better: encode the draft in the card itself (selected nodes are already rendered) and drop the server-side flow map entirely. Delete `flows.ts` in the latter case.
- Effort: M
- Confidence: high
- Dedupe-key: `permit-flow-in-memory`

### F6 — customId encodings exceed Discord's 100-char limit with no guard
- Severity: medium
- Category: bug
- Where: `src/admin/panel/moduleSettings.ts:207,213,244,252,340,354,366,377,389,471`; `src/admin/panel/escalation.ts:205,219,225,273,317`; `src/admin/panel/addonViews.ts:381`; no validation in `packages/ui/src/selects.ts` or `packages/ui/src/layout.ts`
- Problem: `ModuleNameSchema` allows 64 chars and `ConfigKeySchema` 64 chars, so `lumi:modfield:<module>:<field>:<page>` reaches ~143 chars, and `lumi:addon:install:<repo>:<module>` ~150. Discord rejects the whole component/message, so one long-named module makes its settings page and the addon browse page fail to render — with no actionable error.
- Fix: Shorten the grammar and assert it: index module/field by a stable short hash or position (`lumi:f:<moduleIdx>:<fieldIdx>:<page>`), or add a single `encodeCustomId(...parts)` helper in `common.ts` that throws in dev / hashes in prod when the joined string exceeds 100. Same helper should replace every hand-built template string.
- Effort: M
- Confidence: high
- Dedupe-key: `customid-length-unbounded`

### F7 — Panel config writes do not invalidate `readTypedConfig` caches
- Severity: medium
- Category: bug
- Where: `src/admin/panel/moduleSettings.ts:99-128`; `packages/module-kit/src/helpers.ts:61-67,111-119`; `src/core/ConfigService.ts:87-90`
- Problem: `writeModuleConfig` calls `configService.set`, which invalidates only the `config` namespace. Module code reads through `readTypedConfig`, which caches the parsed result in the module's own cache namespace for 10 s, and nothing publishes an invalidation for it. Every panel edit (and every `modreset`) is stale for up to 10 s on all replicas, and toggles via `moduleManager` (which invalidates only `modules`) have the same gap.
- Fix: After `configService.set`, call `invalidateTypedConfig` for the target module (or have `ConfigService.set` publish `config:<guildId>` and have module caches subscribe to that prefix). One invalidation path, not two caches with unrelated TTLs.
- Effort: S
- Confidence: high
- Dedupe-key: `typed-config-cache-stale`

### F8 — Two pagination systems and two permit-list renderers in one panel
- Severity: medium
- Category: coherence
- Where: `src/admin/panel/common.ts:126-143` (`pageRow`) used by `moduleList.ts:114` and `addonViews.ts:338`; `@lumi/ui` `createPaginationRow`+`formatPageFooter` used at `src/admin/panel/permit/listViews.ts:110-148,214-226`; duplicated permit list at `src/admin/panel/hubViews.ts:153-200` vs `listViews.ts:47-163`
- Problem: The hub shows permits as a hand-rolled `slice(0,10)` blob (`hubViews.renderPermits`) while the permit panel shows the same data with real pagination, builtin badges and a select menu. Pagination buttons are built two different ways (custom `pageRow` vs `@lumi/ui`'s row builder), and `common.panelOptions` disables tabs on some pages and hand-appends `navigationRow` on others (`hubViews.ts:174`), so tab order and separators differ page to page.
- Fix: Make `hubViews.renderPermits` delegate to `listViews.mainCard(context, 0)` (one permit list). Delete `common.pageRow` and use `createPaginationRow`/`formatPageFooter` everywhere. Make `panelOptions` the only place that appends the tab row; delete the manual `navigationRow` call.
- Effort: S
- Confidence: high
- Dedupe-key: `dual-pagination-and-permit-list`

### F9 — Moderation escalation editor is core panel business logic (and a third copy of the same form)
- Severity: medium
- Category: coherence
- Where: `src/admin/panel/escalation.ts` (332 LOC, esp. `:24-28` action set, `:151-187` draft parsing, `:257-332` modals); `src/admin/panel/moduleActions.ts:236-284,372-483`; duplicate of `apps/dashboard/src/lib/components/EscalationInput.svelte` (237 LOC)
- Problem: `timeout|kick|ban|quarantine`, warn-count semantics, duration bounds and the `quarantineRoleId` cross-check (`moduleActions.ts:417-420`) are moderation policy, hard-coded in the generic panel. The same editor is reimplemented in Svelte, and `modbool`/`modclear`/`modreset` all have escalation-aware branches sprinkled through a 483-line action switch.
- Fix: Move `escalation.ts` and the `esc*` action cases to the moderation module as a `ConfigFieldRenderer` contribution; core keeps only the generic `boolean/number/string/json/select/picker` renderers. Delete the `quarantineRoleId` special case from `moduleActions.ts`.
- Effort: L
- Confidence: medium
- Dedupe-key: `escalation-in-core`

### F10 — Addon views silently truncate; `ReposPerPage` implies pagination that does not exist
- Severity: medium
- Category: ui
- Where: `src/admin/panel/addonViews.ts:39` (`ReposPerPage = 25`, never used for a page row), `:240` (`repos.slice(0, 25)`), `:125-137` (5 installed), `:429-453` (10 lines, 25 select options)
- Problem: With >25 repos or >25 installed add-ons, entries are unreachable: no page row, no "and N more" on the repo/install lists, and the select menus are hard-capped. The constant name claims pagination that was never built, and `renderHome`'s footer is the only place that admits truncation.
- Fix: Add `pageRow`/`paginate` to `renderRepos` and `renderInstalled` (same `ModulesPerPage` split), or make the select menus "type to filter" via autocomplete. Delete `ReposPerPage` if neither is done.
- Effort: S
- Confidence: high
- Dedupe-key: `addon-list-unpaginated`

### F11 — Panel ownership is enforced for `lumi:*` but not for `permit_*`
- Severity: low
- Category: security
- Where: `src/admin/panel/HubPanel.ts:87-97` (owner check) vs `src/core/dispatch.ts:389-410` (no `interactionMetadata` check before `panel.handleInteraction`)
- Problem: Any admin who can see another admin's permit panel can drive it (assign/delete permits) because `permit_*` customIds are static and carry no ownership. The two panels therefore have different notions of "mine". Not a privilege escalation — `requireAdminAccess` still runs — but it silently invalidates the hub's own "This panel belongs to another user" promise.
- Fix: Move the ownership check into one shared `assertPanelOwner(interaction)` used by both `HubPanel` and the `permit_*` branch of `dispatch.ts` (or drop it in both and rely on the admin gate; pick one).
- Effort: S
- Confidence: high
- Dedupe-key: `panel-ownership-inconsistent`

### F12 — `replyEphemeralError` discards failures without logging
- Severity: low
- Category: bug
- Where: `src/admin/panel/common.ts:79-94`
- Problem: Every branch ends in `.catch(() => undefined)`, so an expired interaction, a 400 from an oversized card (see F6) or a missing-permission error on `editReply` is indistinguishable from success. This is the shared error path for all addon actions (`addons.ts:136,222,269`) and permit actions.
- Fix: Keep the `followUp` fallback but log the first failure (`services.observability.logger.warn`) and return a boolean so callers can stop swallowing. Thread `services` in, or accept a logger argument.
- Effort: S
- Confidence: high
- Dedupe-key: `swallowed-panel-errors`

## Long tail

- `src/admin/panel/moduleSettings.ts:145-151` — `isModuleFeatureEnabled` is a one-line pass-through to `moduleLoader.isEnabled`; inline it (3 call sites).
- `src/admin/panel/modules.ts:14-15` — `moduleItems` re-filters `origin === "bundled"` although both callers (`moduleList.ts:44-46`, `hubViews.ts:38`) already did; drop the filter from one side.
- `src/admin/panel/hubViews.ts:87-138` — "Stored settings" dumps raw internal keys (`slice(0,20)`) into a user-facing card; replace with a count or delete.
- `src/admin/panel/moduleList.ts:104` — jump-menu options `.slice(0,25)`; past 100 modules pages 26+ are only reachable one click at a time.
- `src/admin/panel/permit/createActions.ts:186-193` — selecting 25+ nodes across namespaces silently truncates to 25 with no warning.
- `src/admin/panel/permit/listActions.ts` — 8 `interaction.update(...)` calls with no `.catch`, unlike the hub's `showPanel` helper.
- `src/admin/panel/roles/shared.ts:97-146` — duplicated pagination (`pageItems`/`pageTotal`/`pageButtons`) and `postCard`, third copy of the layout logic.
- `src/admin/commands/index.ts:50-86` — `/config` autocompletes addons too but the error text says "module"; identical render path to `/lumi → Modules`.
- `src/index.ts:1` — core imports itself via the `@lumi/admin` path alias; drop the alias for in-tree imports.

## Deletion candidates (table)

| path | reason | risk |
|---|---|---|
| `modules/roles/autorole/admin.ts` (538) | no import/call site anywhere | none — verified by repo-wide grep |
| `modules/roles/voiceroles/admin.ts` (636) | same | none |
| `modules/role-menus/menu/admin.ts` (1143) | same | none |
| `modules/utility/tempvc/admin.ts:630-1194` | only `handleAdminInteraction` (line 254) is imported; all `renderTempVc*`/`handleTempVcGeneratorModal`/`handleTempVcModuleAction` are unreferenced | none |
| `src/admin/panel/roles/{shared,actions,modals,index}.ts` (169) | only consumers are the dead files above; `actions`/`modals` just re-enter `adminRegistry` | none |
| `src/admin/panel/registry.ts` `AdminContribution` path (7-21,34-36,44-46,60-69) + `ModuleAdminDefinition` in `packages/module-kit/src/index.ts:53-68` | never populated; O(n) loops per click | low — a future admin hook must be a new contract, not this one |
| `src/admin/panel/moduleActions.ts:70-72` `adminRegistry.handleAction` call | dead dispatch hop | none |
| `src/admin/permits/flows.ts` (67) | replace with Redis-backed state or card-encoded draft (F5) | medium — rewrites `PermitPanel` state methods |
| `src/admin/panel/common.ts:126-143` `pageRow` | superseded by `@lumi/ui.createPaginationRow` | none |
| `src/admin/panel/escalation.ts` (332) | move to moderation module (F9) | medium — needs a ConfigField renderer seam |

## Do-not-touch

- `GuildModule` as the sole enablement truth (`moduleActions.toggleModule`): correct per invariant 2; the bug is that the panel *also* renders a `settings.enabled` field, not the toggle itself.
- Separate `permit_*` customId namespace and its dispatch in `src/core/dispatch.ts:389-410`: this is what lets permit editing survive a bot restart (static ids, no in-card state) and is the right model — F5 asks to copy it, not remove it.
- `isBotOwner` checks on addon management and `*` permits: deliberate, correct (addons are installer-level, not guild-level).
- Bot-owner vs Manage-Server split via `hasAdminAccess` + `permitEnforcementEnabled`: matches `commandGuards`, so the double check per click is redundant but not wrong.
- Two UIs (Discord panel + `apps/dashboard`): intentional. The finding is that they duplicate *logic* (escalation form, config field encoding), not that both exist.
