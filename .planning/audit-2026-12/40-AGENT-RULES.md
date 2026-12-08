# Standing agent rules (applies to every sub-agent from here on)

Read this before starting. It overrides any conflicting line in an individual brief.

## Verification — scoped only, never the full suite

Do **not** run `bun run typecheck` or `bun run test` (whole repo). Several agents share one
worktree, so a full run measures their half-finished edits and wastes minutes.

Run, in this order:

```sh
bunx biome check <paths you touched>
bunx vitest run <test paths for your area>
bunx tsc --noEmit 2>&1 | grep -E '<your paths>'   # fix only YOUR errors
```

Errors outside your paths belong to another agent — do not "fix" them, do not report them as
your failure. The orchestrator runs one combined gate when everyone is done.

Skip `dashboard:typecheck` and `dashboard:build` unless your change is inside `apps/dashboard`.

## Zero backwards compatibility

No alias, re-export-for-compat, dual-read, legacy fallback, `z.literal(...).default(...)`,
"if the old shape" branch, feature flag to keep the old path, or deprecation shim.

If you find one outside your scope: report it as
`path:line — what it preserves — suggested action`. Do not silently leave it.

## Code style

- No prose comments. No banner/separator comments. No comment that restates the code.
- Keep a comment only for a non-obvious constraint, a platform limit, a security assumption,
  or a migration consequence.
- Components V2 only. `EmbedBuilder` is a lint error.
- `GuildModule` is the only enablement truth.
- One language: English, `en-US` for dates and numbers. No i18n, no locale config.

## Scope discipline

Stay inside your assigned globs. Do not reformat unrelated files, do not "while I'm here"
refactor, do not rewrite a file you only needed to read. If your change requires touching a
file outside your scope, do the minimum edit and name it in your report.

## Reporting

At most 10 lines: what changed, what you deleted (with LOC), anything incomplete, anything you
deliberately skipped, and any shim or violation you found but did not fix.
