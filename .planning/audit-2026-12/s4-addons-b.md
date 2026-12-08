# addons group B + addon platform — consolidated ledger
Files read: 7 findings + `lumi-addons/AGENTS.md`, `lumi-addons/scripts/validate.ts`, `packages/module-runtime/src/manifest.ts`, `modules/utility/tempvc/*`, all 11 `manifest.json` | Raw findings: 68 | Canonical items: 34

Owner directive applied: **zero backwards compatibility** — every "keep/shim/alias/dual-read" option below is recast as *delete the old path and update all callers in the same change*.

## A. Verified live breakage (feature cannot work)
| id | defect | where | evidence | fix | LOC |
|---|---|---|---|---|---|
| dragme-nodefer | `execute` never defers, replies only after ~12 awaits + `channel.send` + DB write | `dragme/commands/dragme.ts:52-292`, first reply `:284` | card is posted and `pending` saved, then reply throws "Unknown interaction"; retry hits "Already Pending" — self-inflicted dead end | `deferReply({flags:Ephemeral})` first statement, `editReply` in body + `fail()` | -3 |
| dragme-claim-before-ack | atomic `claimPendingRequest` runs before `deferUpdate()` | `dragme/listeners/interactions.ts:157-172`, uncaught at `:34` | slow claim → defer throws → card keeps live buttons while record is gone; every click answers "Request Gone" | `deferUpdate()` right after the expiry check; `.catch` around `handleButton` | +6 |
| dragme-voice-first | refuses to run unless requester is already connected; `voice.setChannel` cannot place a disconnected member | `dragme/commands/dragme.ts:169-175`, `interactions.ts:199` | `/dragme` only serves channel-hopping, i.e. the least useful case of "pull me into VC" | drop the "Join Voice First" guard; use `requester.edit({ channel })` | -8 |
| thread-lock-strand | `setLocked` throws → archive never attempted, generic catch re-arms 15 min forever | `thread-cleaner/tasks/cleanup.ts:48-51`, `:53-71` | one permanent warn per failing thread indefinitely, thread never cleaned; `50001/50013` unclassified | separate `.catch` per mutation, always attempt `setArchived`, drop state on `50001/50013`, attempt counter ≤3 | +18 |
| thread-cluster-sweep | scheduler takes a **global** `scheduler:<job>` lock while `client.guilds.cache` is per-cluster | `thread-cleaner/tasks/cleanup.ts:136-142`; CROSS `src/core/modules.ts:911-918`, `packages/scheduler/src/index.ts:113-126` | per-guild interval × cluster count; `offset`/`budget` computed on a random shard subset — affects every `TaskDefinition`, not just this addon | job name `${moduleName}:${task.name}:${CLUSTER_ID}` (core fix); no addon change | +5 core |

## B. Security & data-integrity
| id | defect | where | impact | fix | LOC |
|---|---|---|---|---|---|
| addon-actor-hierarchy | rule creation checks only *bot* hierarchy, not the actor's | `activity-roles/commands/activityroles.ts:95-107`, `runtime.ts:19-40`; core parity `modules/roles/voiceroles/index.ts:163-175` | any `mod.*` holder can make the bot hand out a role **above their own** top role (priv-esc); role-granting surfaces enforce different policy | `canManageRoleAs(guild, actor, role, me)` in `@lumi/addon-kit`; delete the 3 private wrappers (`runtime.roleAvailability`, `promoter.manageableRole`, `canManageGuildRole`) | +14/-40 |
| steal-viewchannel | `/steal` resolves a pasted link's channel with no guild check and no `ViewChannel`/`ReadMessageHistory` | `utility/commands/steal.ts:256-272`, gate `:331` | ManageEmojis holder exfiltrates emojis from `#staff-private` and reads message emoji sets they cannot open | `guild.channels.cache.get()` + `findMissingPermissions([...], channel.permissionsFor(member))`; thread `member` into `runSteal` | +18 |
| gdpr-global-delete-in-guild-hook | per-guild `deleteUserData` calls `deleteForUser` (all guilds) | `activity-roles/index.ts:36-43`, `booster-roles/index.ts:86`, `dragme/index.ts:52`; correct pattern `economy-games/index.ts:89` | wipes the grant ledger in guild B → a role held in B becomes permanently unrevokable; dragme double-counts `deleted` | `deleteForGuildUser(guildId, …)` + invalidate that one key; global purge becomes an owner-only command | -6/+6 |
| translate-privacy-false | `/translate` writes source text to L1+Redis (10 min) while manifest/README promise nothing is retained; no `dataLifecycle` | `utility/commands/translate.ts:143-173`, `manifest.json:15`, `README.md:36,47` | false data contract + erasure impossible (`deleteForUser` cannot reach cache keys) | **delete the cache write**; keep the statement as written; no dataLifecycle | -12 |
| addon-banned-imports-typecheck | addons `tsconfig` path-maps the 8 banned packages | `lumi-addons/tsconfig.json:29-38` | a banned import typechecks; only Biome catches it — the "untrusted addon" boundary is opt-in | delete all 8 mappings (only `@lumi/addon-kit`, `/testing`, `@lumi/ui` remain) | -10 |
| componentsv2-unenforced | `EmbedBuilder`/`embeds:` pass both gates; scaffolder emits `content:`+`ephemeral` | `biome.json:38-58`, `scripts/validate.ts:150-182`, `scripts/create.ts:59-70,92-102` | the V2 invariant holds by discipline only; the generator actively regresses new addons | Biome `noRestrictedSyntax` + validator regex; regenerate `create.ts` from `thread-cleaner` | +40 |
| dragme-no-spam-limit | only limiter is "one pending record"; Cancel is instant and self-service | `dragme/commands/dragme.ts:34-51`, `:219-233`, `interactions.ts:60-86` | `create→cancel` loop posts unbounded cards into the request channel; N members = N live cards for 60 min | `cooldownSeconds: 30` + `maxPendingPerGuild` (default 25) | +12 |
| addon-utility-no-limits | both utility commands hit third-party HTTP with no `cooldownSeconds`/`concurrency` | `utility/commands/steal.ts:297-313`, `translate.ts:176-191` | 5×256 KB downloads + 5 emoji creates per invocation, unbounded Redis keys | `cooldownSeconds:10,concurrency:1` (steal), `3/1` (translate) — declarative | +4 |

## C. Correctness & concurrency
| id | defect | where | impact | fix | LOC |
|---|---|---|---|---|---|
| cooldown-claim-quintuplication | 5 addons hand-roll the TTL claim; one is fail-closed in production | `confessions/data.ts:602-621`, `economy-games/data.ts:6,103`, `multi-lounge/data.ts:202-221`, `promoter/engine.ts:317-318`, `thread-cleaner/listeners/message-create.ts:24-28` | `setNx` returns `false` (does not throw) without Redis, so `thread-cleaner`'s `.catch(()=>true)` is dead → **activity never extends the deadline, live threads get archived**; `confessions` does it twice (kit import in `confess.ts:13` + local copy) | `claimCooldown`/`tryKeyLock` everywhere (`multi-lounge` copy dies with the addon); delete the 5 copies | -70 |
| thread-create-unlocked-write | tracking write takes no lock while the sweep holds `threadLockKey` across read→archive→delete | `thread-cleaner/listeners/thread-create.ts:28-35` vs `tasks/cleanup.ts:27,52` | unarchive re-arms `dueAt`, sweep deletes it → thread archived anyway and never tracked again; `_newlyCreated` discarded so `action` is re-captured | wrap in `withKeyLock`; branch on `newlyCreated` | +12 |
| activity-revoke-flap | substring match on live presence ⇒ immediate `roles.remove` per flip | `activity-roles/runtime.ts:107-118`, `logic.ts:56-94`; parity `tempvc`/`voiceroles graceSeconds` | Spotify pause / game switch = 2 REST calls + ledger write per flip; no debounce anywhere | write `revokeAt = now+graceSeconds` (default 300) into the grant record; sweep performs the removal | +20 |
| activity-disable-orphans | disable stops listeners and forces `sweep` to `{0,0}`, so granted roles are never removed | `activity-roles/tasks/sweep.ts:28-30`, `index.ts:54-57`; `src/core/modules.ts:888-917` | disabling/uninstalling leaves a permanently applied role population with no undo path | removal-only pass on `listGrantedTargets` when disabled + `/activityroles purge` | +25 |
| activity-rule-prune | role deletion never prunes rules | `activity-roles/data.ts:59-81`, `runtime.ts:94-98`; parity `voiceroles/index.ts:298-319` | dead rules re-read, re-sorted, re-evaluated on every presence update and render as `<@&deleted>` | `roleDelete` listener deletes matching rules + ledger rows | +22 |

## D. Performance
| id | defect | where | cost | fix | LOC |
|---|---|---|---|---|---|
| sweep-full-member-fetch | `guild.members.fetch({withPresences:true})` per guild per 10 min, guilds sequential, lock TTL 9 min | `activity-roles/tasks/sweep.ts:45-106`, `promoter/engine.ts:245-250` | re-downloads gateway state the Presence Intent already streams; on 20k-member guilds a run outlives its own lock → two replicas per guild | build candidates from `members.cache`, `fetch(id)` only for missing granted ids (`mapWithConcurrency 5`), guilds `mapWithConcurrency 3`; disappears into `reconcileRoleGrants` | -80 |
| thread-scan-no-predicate | every tick re-reads 5 000 full JSON rows to act on ≤1; unbounded paging when nothing is due | `thread-cleaner/tasks/cleanup.ts:85-126`, `:146-159`; `packages/db/.../moduleData.ts:847-893` | 1 000 guilds ⇒ `budget=1` ⇒ ~17 days to drain 500 due threads while paying 5 000 reads/turn | encode `dueAt` in the key (`prefix:"due:"`) **or** add `valueFilter/dueBefore` to `ModuleDataQuery` (db owner), page cap 4 | -40/+30 |
| activity-member-update-storm | `guildMemberUpdate` reconcile retriggers on the module's own role writes | `activity-roles/listeners/member-update.ts:14-40`, registered `index.ts:48` | one 3-role reconcile ⇒ 3 extra full reconciles | **delete the listener + registration**; sweep is the repair path | -41 |
| thread-delete-ungated | every thread deletion in every guild issues `deleteMany` + `dropCache` | `thread-cleaner/listeners/thread-delete.ts:5-12` | DB write + Redis pub/sub per thread delete on 100k guilds that never enabled it | `isEnabled(guildId, ModuleName)` guard | +2 |
| addon-card-helpers | 10 addons re-derive relative time (29 `formatTimestamp` sites) + empty-state copy | `activity-roles/ui.ts:26`, `booster-roles/ui.ts:104`, `confessions/ui.ts:268`, `dragme/ui.ts:44`, `economy-games/ui.ts:165`, `promoter/ui.ts:80`, `rolementions/ui.ts`, `status/ui.ts`, `thread-cleaner/ui.ts`, `utility/ui.ts:22-46` | same helper, 10 divergences, 10 chances to render a date wrong | `relativeTime(date)` + `emptyStateCard(title, hint)` in `@lumi/ui` | -120/+30 |

## E. Coherence — one concern, N implementations (definitive shared-platform table)
Six concerns cover **10 of 11 addons**; every row's replacement lives in the new `@lumi/addon-kit` unless it is a UI/DB primitive.

| id | concern | addons | all locations | canonical replacement | what must change | LOC |
|---|---|---|---|---|---|---|
| addon-config-wrapper | `getConfig` boilerplate (`getConfig`×7, `readConfig`×1) | 8 | `booster-roles/config.ts:24-37` (with a try/catch→defaults the others lack), `confessions/config.ts:20-26`, `dragme/config.ts:14-19`, `economy-games/data.ts:43-60`, `multi-lounge/data.ts:57`, `promoter/data.ts:48`, `rolementions/config.ts:55-63`, `thread-cleaner/config.ts:15-21` | `defineConfig({key,schema})` → `{get,save,invalidate}` | delete 8 wrappers + the booster try/catch (silent fallback) | -120 |
| addon-module-name | module-name literal + `services.moduleName ?? ModuleName` | 10 | 10 name literals (`data.ts`×5, `config.ts`×3, `constants.ts`, `booster-roles/config.ts:5`); fallback in 4 files (`rolementions/config.ts:75`, `booster-roles/config.ts:21` +2); `dragme/ui.ts:17` `CustomPrefix` | `defineAddon` injects `ctx.moduleName`; `ids.ts` prefix pattern is the documented default | delete every literal/fallback; buttons built from `ctx.moduleName` | -30 |
| addon-guards-in-execute | `requireGuild`/`isEnabled`/permission checks re-done inside `execute`, with a divergent "Module Disabled" copy and guild-scoped `me.permissions` | 11 (utility 40 LOC; 6 `isEnabled` sites in activity-roles alone) | `utility/commands/steal.ts:315-353`, `translate.ts:193-201`, `activity-roles/listeners/*.ts` ×6, `dragme/commands/dragme.ts:62`, `interactions.ts:33`, `multi-lounge/commands/lounge.ts:24-34` | declarative `guildOnly/userPermissions/botPermissions/cooldownSeconds/concurrency` on `CommandDefinition` (already enforced in `commandGuards.ts:158-315`) | **delete all of it** (zero-BC: do not preserve the friendlier copy) | -90 |
| addon-mock-harness | second mock of `moduleData`/`cache`/`moduleConfig` | 7 local builders vs 6 kit users | `confessions/tests/cache.test.ts:15-120`, `multi-lounge/tests/lounge.test.ts:17-194` (552 LOC), `activity-roles/tests/runtime.test.ts:56`, `promoter/tests/promoter.test.ts:106`, `rolementions/tests/rolementions.test.ts:19`, `dragme/tests/dragme.test.ts:31`, `economy-games/tests/services.test.ts:19` | `createMockModuleServices` widened to `{configValue,data,cache,distributed,calls}` + `createMockRole/Member/Guild/Channel`; `takeIf` accepts `Record|predicate` (mock currently predicate-only, real db accepts both) | delete 7 builders + the `takeIf` shim; harness contract becomes typed | -700 |
| addon-role-engine | presence→role reconcile: ledger, coalesced per-member lock, hierarchy gate, sweep, listener set | 2 (≈460 vs ≈570 LOC) + booster-roles reconciler (3 969 LOC total) | `activity-roles/data.ts:134-243` + `runtime.ts:71-159` + `tasks/sweep.ts:24-90` + `index.ts:46-52` **vs** `promoter/data.ts:106-188` + `engine.ts:103-232,234-306,46-53` + `index.ts:245`; `booster-roles/roles.ts:275-301`, `tasks/sweep.ts:26-122` | `createGrantedLedger`, `reconcileRoleGrants({targets,desired,record})`, `guardedSweep({lockTtlMs,concurrency})`, `presenceText(presence)` | addons keep only their matcher (`logic.ts`, status/tag rules, booster CRUD); **do not merge the addons** — togglability is invariant | -900 |

| addon-gdpr-generic | per-guild erasure, 3 wrong implementations | 4 | see `gdpr-global-delete-in-guild-hook` above | `deleteGuildUserData(services, moduleName, guildId, userId)` | one call per addon | -20 |
| addon-error-swallow | 133 `catch(() => …)` sites; only booster-roles logs; error cards rebuilt per addon | 11 | `packages/…` no aggregator; `utility/commands/steal.ts:164-177` is the only real classifier | `safeDiscord(op,{onError})` + `showError(interaction,message)` card | replace bare catches on every write path | ±0 |

**Platform/tooling duplication (the 11th addon is the toolchain):**
| id | concern | where | canonical choice | LOC |
|---|---|---|---|---|
| validate-duplicates-manifest-schema | validator hand-reimplements ~90 lines of schema and already drifts (`configFields.type`, `displayName≤50`, `configKey`/`entry` regex, `dependencies`, `capabilities` shape) | `lumi-addons/scripts/validate.ts:29-37,49-125` vs `packages/module-runtime/src/manifest.ts:56-90`; all 11 manifests *do* parse the real schema | delete `validateManifest`+`ManifestRequired`, `import { ModuleManifestSchema } from "@lumi/module-runtime"` (scripts/ is tooling, not addon code) | -97/+25 |
| create-scaffolder-noncompliant | generator emits `content:`+`ephemeral`, `category:"Add-ons"`, `version 1.0.0`, `configFields[].name/defaultValue` — and `validate` passes it | `scripts/create.ts:59-70,92-102` | template from `thread-cleaner`; round-trip the output through `ModuleManifestSchema` | +30/-20 |

## F. Bloat & deletions
| path | LOC | why safe | risk |
|---|---|---|---|
| `lumi-addons/multi-lounge/**` | -1 531 | duplicate voice-clone lifecycle; only ~60 useful lines (`allBusy`, `nextFreeNumber`, `maxExtras`, cooldown, counters) | medium — feature regression unless the 5 deltas land in tempvc *in the same release* |
| `activity-roles/data.ts:134-243` + `runtime.ts:71-159` + `tasks/sweep.ts:24-90` | -460 | superseded by `@lumi/addon-kit` engine | medium — only after the engine exists |
| `promoter/data.ts:106-188` + `engine.ts:103-306` | -440 | same | medium |
| `booster-roles/roles.ts:275-301` + `tasks/sweep.ts:26-122` | -180 | same engine + `canManageRoleAs` | low |
| 7 local `createMockServices` + `takeIf` shim | -700 | kit harness widened | low |
| `booster-roles/config.ts:30-36` (try/catch→defaults) | -7 | §9 zero silent fallbacks | low |
| `booster-roles/tests/roles.test.ts:395-401,404-422` | -24 | tautologies + `expect(true)` placeholder asserting nothing | none — `botRoleGuard` is real priv-esc logic, replace with a real test |
| `scripts/validate.ts:29-37,49-125` | -97 | superseded by core schema | low |
| `lumi-addons/tsconfig.json:29-38` | -10 | 8 banned-package mappings, 0 importers | none |
| `@lumi/foundation` mapping + `validate.ts` allowlist entry + `lumi-addons/AGENTS.md:36` | -3 | 0 imports in 111 files; package is being deleted | none |
| `scripts/setup.sh:18-19`, `scripts/link.sh:14-15` | -8 | machine-specific `/home/rebiz/...` fallback; masks missing `LUMI_PATH` | none |
| `confessions/data.ts:602-621`, `economy-games/data.ts:103-110` | -45 | duplicate `claimCooldown` | low — kit version already imported |
| `activity-roles/listeners/member-update.ts` (+`index.ts:48`) | -41 | self-triggering | low |
| `thread-cleaner/state.ts:9` `createdAt`, `config.ts:13` `DefaultConfig` | -4 | never read / single use | none |
| `dragme/index.ts:62-64`, `ui.ts:17`, `data.ts:47-58`, `targetUserId` (+`ui.ts:48`, `:127-134`) | -45 | no-op `onLoad`, `CustomPrefix` dup, unused delete, decorative target | low — command signature + README change |
| `@lumi/ui` `cardCreateOptions` identity fn | -3 | pure type rename, 2 call sites | low |
| `requirements/conflicts/capabilities: []` ×11 | -33 lines | schema defaults them to `[]` | none |
| `.github/dependabot.yml` npm ecosystem | -6 | `package.json` has zero dependencies | none |

## G. UI / UX
| id | problem | where | fix |
|---|---|---|---|
| dragme-dead-cards | every terminal state edits the card in place, leaving 3 dead buttons forever; no cleanup command | `dragme/ui.ts:121-137`, `interactions.ts:174-214`, `tasks/sweep.ts:48` | delete the card on terminal state; `keepOutcomeCards` default `false` |
| thread-no-preview | mass-archive module with no command, no dry-run, no modlog, no undo; `lock` never released on unarchive | `thread-cleaner/index.ts:17` (`commands: []`), `cleanup.ts:48-52` | `/thread-cleaner status|preview|run` (`requiredPermit`+confirm), one modlog case per batch, `setLocked(false)` on unarchive |
| activity-check-lies | unmanageable roles are logged nowhere and printed under "Roles matching now" | `activity-roles/runtime.ts:92-135`, `commands/activityroles.ts:248-257` | warn once per `(guild,role)`; separate "Not manageable" section |
| utility-silent-truncation | `/steal` slices to 5 with no report; `/translate` truncates byte-naive (splits surrogates, unclosed fences) | `utility/commands/steal.ts:200,287`, `translate.ts:236-248` | `skipped` count + footer line; code-point truncation + close fences |
| utility-language-theatre | `CODE_PATTERN` accepts `zz`/`xx`/`aaa`; 54-name table never enforced; `pt-br` vs `pt-BR` | `utility/commands/translate.ts:13-81` | one `SUPPORTED` code→displayCode map; normalise casing |
| addon-error-cards | error/empty cards rebuilt per addon with divergent copy | see `addon-error-swallow` | `showError`/`emptyStateCard` from `@lumi/ui` |

## H. Structural changes (splits/merges/package moves)
| id | change | from → to | LOC delta | risk |
|---|---|---|---|---|
| addon-kit-package | **one** addon-facing package; addons lose the `@lumi/module-kit` root surface entirely (no subpath that still resolves internals) | `@lumi/module-kit` root → new `@lumi/addon-kit` (`/testing`) | +900 pkg / -600 addons | medium — rewrites 18 `readTypedConfig` call sites; single-line allowlist afterwards |
| manifest-v3 | `apiVersion: z.literal(3)`, **no** `2` branch anywhere; all 11 manifests rewritten + both validators in one change | `apiVersion: 2` → `3` | ±0 | low — nothing external depends on the addon dir yet |
| multi-lounge-to-tempvc | delete addon; express overflow as a tempvc generator `mode: "overflow"` (joinable generator, all-busy trigger, `maxClones`, `{n}` gap reuse, `incr` occupancy) | `lumi-addons/multi-lounge` → `modules/utility/tempvc/{config,voice,types}.ts` | -1 531 / +300 | medium — tempvc already owns grace/channelDelete/cap/GDPR, so the port must inherit `emptyTimeoutMs` not re-invent instant delete |
| thread-cleaner-stays-addon | not promoted to first-party; F1 fixed in core so every task is cluster-correct | addon → addon | ±0 | none |
| addons-tsconfig | delete 8 banned mappings; `scripts/` joins the typecheck project (generator + gate are the only untypechecked TS) | 8 mappings + `exclude:["scripts"]` → 3 mappings | -10 | none |

**Per-addon verdict**

| addon | LOC | verdict | one-clause justification | LOC impact |
|---|---|---|---|---|
| activity-roles | 1 921 | rewrite on shared engine | matches presence→rules→ledger exactly the shape `promoter` duplicates (−460 addon) | -460 |
| booster-roles | 3 969 | rewrite on shared engine | 2.4× activity-roles for the same reconciler plus CRUD | -350 |
| confessions | 3 680 | keep+fix | kit `claimCooldown` already imported in `confess.ts` while `data.ts` keeps a private copy | -60 |
| dragme | 1 191 | keep, rewrite as join queue | only moderated join queue in the repo, but currently a novelty that re-implements `Connect` and spams cards | -120/+60 |
| economy-games | 3 875 | keep+fix | correct GDPR pattern, but a fifth `claimCooldown` copy and an eighth config wrapper | -50 |
| multi-lounge | 1 531 | **delete** | second voice-clone lifecycle beside tempvc, missing ownership/grace/cap/GDPR/channelDelete | -1 531 |
| promoter | 1 645 | rewrite on shared engine | duplicates activity-roles' ledger, lock, sweep and listeners almost line-for-line | -250 |
| rolementions | 2 027 | keep+fix | guard/name/mock drift only; feature is unique | -40 |
| status | 1 505 | keep+fix | mock + card helper drift only | -20 |
| thread-cleaner | 686 | keep as addon | 4 small files, no duplication against `modules/`, and promotion buys nothing a core task fix doesn't | -30/+90 |
| utility | 996 | keep | `emojis.create` and translate exist nowhere in `modules/` or `src/` — genuinely load-bearing | -40/+50 |
| **net** | **23 026** | | tempvc port + addon-kit + ui helpers ≈ +1 400 | **≈ -1 550** |

**Normalised `apiVersion: 3` manifest template** (required: everything not marked `?`; empty arrays are deleted because the schema defaults them):

```jsonc
{
  "apiVersion": 3,                       // literal(3) only
  "name": "example",                     // required, must equal dir name, ^[a-z][a-z0-9-]*$, ≤64
  "displayName": "Example",              // required, 1..50
  "emoji": "✨",                          // required, 1..10
  "category": "Utility",                 // required now (was optional); one of the 7 fixed values
  "description": "One sentence.",        // required, 1..200
  "version": "3.0.0",                    // required, exact semver, must be 3.x now
  "entry": "index.ts",                   // required, relative, .js/.ts, no "..", must exist
  "configKey": "example-config",         // required now (every addon already has one)
  "minBotVersion": "2.0.0",              // required now (all 11 omit it ⇒ every addon claims every bot)
  "endUserDataStatement": "…",           // required, ≤1000, must match a dataLifecycle if one exists
  "configFields": [                      // required (may be [])
    { "key": "logChannelId", "label": "Log channel", "type": "channel",
      "feature": "logging",              // new: config-group, replaces the ad-hoc `category` on fields
      "default": null, "channelTypes": [0, 5], "required": false }
  ],
  "dependencies": {}                     // optional; if present, every key must resolve to a loaded addon
}
// deleted: requirements[], conflicts[], capabilities[] (schema default [] and nothing reads them)
// apiVersion 2 is not supported anywhere: no dual parse, no migration branch.
```

## I. Conflicts & judgement calls
- **Delete vs keep `multi-lounge`** → delete. Tempvc already owns record/expiry/panel/grace/channelDelete/cap; keeping it as a "read-only dashboard shell" would preserve the duplicate lifecycle *and* the bugs (instant empty-delete, unnotified kick on base removal). Cost: five deltas must land in tempvc in the same change.
- **`translate` privacy**: cache-the-text + rewrite the statement vs delete the write → **delete the write**. Zero-BC rules out "keep the cache and add a per-guild `cache.clear()` erasure path" (a shim for a promise that was never true).
- **`thread-cleaner` first-party?** → keep addon. Promotion relocates the same sweep and would *invite* a command/admin-panel surface; the only real defect (F1) is a core fix either way.
- **`dragme` keep vs delete** (finding lists "whole addon" with risk=owner-decision) → keep, but rewritten: it is the repo's only moderated join queue, and the reusable fixes (defer, card lifecycle, `member.edit({channel})`) are ~3 files.
- **Redundant `isEnabled` guards**: addon-activity-roles says delete 6 sites, addon-dragme's do-not-touch says keep them for cross-addon coherence → **delete in all 11 at once**. The current coherence is coherent *with a wrong pattern*; zero-BC forbids preserving it "for consistency".
- **`@lumi/addon-kit` vs `module-kit/addon` subpath** → new package. A subpath still resolves `@lumi/module-kit` internals from addon code; a separate package makes the allowlist one line and cannot be bypassed.
- **Tooling says `@lumi/foundation` in the root allowlist is fine** → it is being deleted repo-wide; addon allowlist drops it in the same change (0 importers).
- **`configFields` duplicating the zod schema** (thread-cleaner do-not-touch) → still true, but v3 makes `label`/`type`/`default` mandatory per field so the duplication is at least total, not partial.

## J. Unique high-value items other areas must not miss
- **Scheduler lock is cluster-global** (`src/core/modules.ts:911`, `packages/scheduler/src/index.ts:113-126`) — every `TaskDefinition` in the repo (reminders, temp-roles, tempvc, stats, autorecovery) runs at 1/N cadence. Thread-cleaner is only where it was discovered.
- **`moduleData.list` cannot filter by value** (`packages/db/src/helpers/moduleData.ts:847-893`) — `dueBefore`/`valueFilter` (or key-encoded due times) is the db-side prerequisite for thread-cleaner, dragme's sweep and tempvc's expiry.
- **`createMockModuleServices.takeIf` is predicate-only while `@lumi/db` accepts `Record | predicate`** (`packages/module-kit/src/testing.ts:143` vs `moduleData.ts:678`) — every addon that uses the object form must carry a private shim; widen the mock.
- **`booster-roles/roles.ts:344` `botRoleGuard` is privilege-escalation logic covered only by `expect(true).toBe(true)`** — the highest-risk untested line in the addon set.
- **Biome `noRestrictedSyntax` for `EmbedBuilder`/`embeds:`** applies to core too: 2 occurrences exist repo-wide, and the addon scaffolder is actively teaching the pattern.
- **`@lumi/ui.cardCreateOptions` is an identity function** used as a type rename (`cards.ts:34-36`) — delete repo-wide, not just in dragme.
