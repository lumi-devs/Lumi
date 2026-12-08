# Audit Brief — Lumi v2 + lumi-addons (Dec 2026)

You are one of many parallel audit agents. Each of you owns a **small slice** of the
codebase. Do not audit outside your slice unless a cross-slice defect is required to
explain a finding (then note it as `CROSS:` and keep it short).

## Repos

- Core: `/home/rebiz/opt/workdir/lumi-v2` (bot + first-party `modules/`, `packages/`, `src/`, `apps/dashboard`)
- Addons: `/home/rebiz/opt/workdir/lumi-addons` (third-party-style addons, symlinked `.lumi` -> core)
- Binding rules: `lumi-v2/AGENTS.md` and `lumi-addons/AGENTS.md`. Read yours before judging.

## Hard rules you must assume are correct (do NOT suggest violating them)

1. All modules toggleable; no privileged core module. Enablement truth = `GuildModule` table only.
2. Components V2 only (`@lumi/ui` cards). `EmbedBuilder` / `embeds:` in Discord calls is a defect.
3. Addons are untrusted: no `@prisma/client`, `@lumi/db`, `@lumi/cache`, `@lumi/redis`, `ioredis`,
   `@lumi/module-runtime`, `@lumi/downloader` imports in `modules/**` or addons.
4. No compatibility shims, no legacy aliases, no dual-write, no silent fallbacks.
5. Postgres migrations are versioned only (never idempotent DDL).
6. Every cache read has an explicit namespace.

## What we want from you (in priority order)

1. **Bloat / deletion candidates** — dead code, unreachable branches, duplicate helpers,
   unused exports/deps/files, comments-as-code, over-abstraction, one-implementation interfaces,
   shims/legacy paths. Give exact paths + why deletion is safe.
2. **Correctness bugs** — races, unawaited promises, wrong permission checks, cache/DB
   divergence, missing guild scoping, unbounded growth, resource leaks, error swallowing.
3. **Coherence** — the same concern implemented 2-3 different ways across slices; name the
   canonical one and list the places that must change.
4. **Performance** — N+1 DB/cache, per-message paths doing I/O, missing pagination, redundant awaits.
5. **Security** — injection, permission bypass, SSRF, secret leakage, token handling, role hierarchy.
6. **UI/UX** — Components V2 card consistency, copy quality, empty/error states, dashboard layout,
   accessibility, mobile.
7. **Tests** — what is untested that actually matters; name specific missing test cases.

## Output contract

Write **one** markdown file to
`/home/rebiz/opt/workdir/lumi-v2/.planning/audit-2026-12/findings/<your-slice-id>.md`

Format:

```md
# <slice-id> — <human title>
Scope: <globs actually read> | Files: N | LOC: N

## Summary (max 6 bullets)

## Findings
### F1 — <imperative title>
- Severity: critical | high | medium | low | nit
- Category: bloat | bug | coherence | perf | security | ui | test | docs
- Where: path:line (multiple lines allowed)
- Problem: 1-3 sentences, concrete.
- Fix: exact change. If deletion: say so explicitly.
- Effort: S (<30m) | M (<2h) | L (half-day+)
- Confidence: high | medium | low
- Dedupe-key: <short slug other agents may also find, e.g. "card-error-helper-dup">

### F2 — ...

## Deletion candidates (table)
| path | reason | risk |

## Do-not-touch
<things that look wrong but are intentional, with why>
```

Rules for findings:
- Every finding needs a real `path:line` you actually opened. No speculation about files you did not read.
- Cap at 12 findings; if you find more, keep the highest-value ones and add a "Long tail" list
  of one-liners at the end.
- Prefer 5 sharp findings over 12 vague ones. "Refactor for clarity" is not a finding.
- Do not propose new frameworks, new packages, or new build tooling.
- Do not propose changes that would break the `apiVersion: 2` addon contract.

## Owner directives for this audit round (added after fan-out started)

The owner has explicitly authorised **bold, breaking changes**:

- "Break the codebase if needed to improve it. Do not hold back."
- "Break packages. Make the codebase modular."
- Debloat: remove shims, backward-compat paths, speculative abstractions, dead modules.
- Improve UI and codebase coherence.

Therefore: **package boundary changes, package splits, package deletions, and module
deletions/merges are all in scope.** When you see a god-package, say how to split it and
what the new package names/ownership should be. Still respect the invariants above
(Components V2, GuildModule as truth, no shims, addon untrustedness).

Additional hard directive: **all remaining `EmbedBuilder` / `embeds:` usage must be
removed entirely** — not wrapped, not shimmed. Every remaining embed call site becomes a
`@lumi/ui` Components V2 card. Flag any file that still contains the string `EmbedBuilder`.

## Reporting

Your chat reply to the orchestrator must be **at most 15 lines**: slice id, file path written,
counts by severity, and the 3 highest-value findings as one-liners. No code dumps.
