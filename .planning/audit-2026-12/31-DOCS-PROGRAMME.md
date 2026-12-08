# Developer documentation & packaging programme (Phase 11, expanded)

Owner asks: a real developer pass — how to write plugins/modules/addons, how packaging works,
and setup that a human can follow without asking questions.

## Deliverables

1. **Two tracks, not one.**
   - `docs/authoring/module.md` — first-party module: `defineModule`, manifest v3, config
     schema, commands, components, listeners, tasks, `dataLifecycle`, permits, tests.
   - `docs/authoring/addon.md` — third-party addon: same surface minus `services.db`, plus
     the guideline rules and what is *not* isolated.
   Each ends with a complete runnable example that CI typechecks.
2. **Packaging.** One page that answers, precisely:
   - what a distributable addon is (directory layout, required files, manifest fields),
   - how install/update/pin actually works (`repo`, `ref`, commit pinning, staged install,
     atomic swap, auto-update state),
   - `bun add --production --ignore-scripts --no-save` and what a `requirements` entry may
     contain,
   - how to package for distribution (archive layout, README, LICENSE, version bump rules),
   - a `bun run addon:validate` + `bun run addon:package` flow that produces the archive.
3. **Setup.** `SETUP.md` rewritten as a linear path with copy-paste commands and a check after
   each step:
   - prerequisites, `.env` (every variable the code actually reads), database migrate, Redis,
     Discord app setup (intents, permissions, invite URL), first run, dashboard OAuth, health
     checks, common failures with exact error text.
   - `scripts/setup.ts --check` must verify each step it claims.
4. **README.** Short: what it is, one screenshot, 5-line quickstart, links to the three docs
   above. No feature laundry list.
5. **Docs truth.** Delete the drift: `@lumi/logger` (does not exist), `src/container.ts`
   (does not exist), `ModuleServices` exposing `prisma`/`redis` (it does not), wrong env
   names in `deployment.md`, `PUT` vs `POST` RPC toggle, 6 dead links in `agents/00-index.md`.
6. **Archive the audit trail.** `agents/audits/*.md` become one current doc; history moves to
   `.planning/audit-2026-12/` and leaves the public tree.

## Acceptance

- A new contributor can scaffold, run, test, and install an addon by following `addon.md`
  alone, on a clean machine, with no prior knowledge of this repo.
- Every command in `SETUP.md` is executed by CI in a container.
- No doc claims a package, file, env var, or API that the code does not have.
