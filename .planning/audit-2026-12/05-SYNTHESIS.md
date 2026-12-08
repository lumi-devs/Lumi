# Synthesis Instructions — Master Plan

You are the single consolidation agent. ~30 slice audits wrote files in
`/home/rebiz/opt/workdir/lumi-v2/.planning/audit-2026-12/findings/`.

Read **every** `*.md` in that directory (including `zz-orchestrator-cross-cutting.md`), then
produce ONE document: `/home/rebiz/opt/workdir/lumi-v2/.planning/audit-2026-12/10-MASTER-PLAN.md`.

## Your job

1. **Deduplicate.** Many slices found the same defect from different angles (permit
   re-implementation appears in 6 files; `setCachedConfig` in 4; `services.helpers`/
   `services.data` in 3). Merge them into one finding with all locations listed.
2. **Reject weak findings.** Drop anything that is taste, speculation, or a rename for its
   own sake. Drop anything contradicted by another slice. Say what you dropped and why
   (section "Rejected").
3. **Contradictions.** Where two slices disagree (e.g. "delete `@lumi/audio`" vs "keep"),
   decide and justify in one sentence. Section "Arbitration".
4. **Sequence.** Produce a dependency-ordered plan where each step keeps the repo
   typecheck-green and test-green. Group into phases.
5. **Budget.** Estimate LOC delta per item. The owner wants net **negative** LOC: deletes
   must fund additions.

## Owner directives (non-negotiable)

- Break the codebase if needed. No holding back.
- **Make packages modular**: split god-files/god-packages; package boundaries must be honest.
- **Debloat**: delete dead modules, dead packages, dead exports, shims, speculative abstractions.
- Improve UI (in-Discord cards AND dashboard).
- Improve codebase coherence; one canonical implementation per concern.
- Components V2 only; no `EmbedBuilder` anywhere (already true — keep it that way and add a lint gate).
- `GuildModule` table is the only enablement truth.
- Addons are advisory-guideline based (owner decision): the fake "sandbox" claim is removed,
  docs state plainly that addons run in-process with full Node access.
- **Zero backwards compatibility.** No shims, aliases, dual-read, v2 addon support, or
  fallback paths. Old paths are deleted and every caller updated in the same change.

## Required plan structure

```md
# Master Plan — Lumi v2 debloat & coherence (Dec 2026)
## 0. Verdict (<=10 bullets: what is actually wrong, in order)
## 1. Verified severe defects (table: id | defect | file:line | proof | blast radius)
## 2. Target architecture (before/after package + module map, in ASCII)
## 3. Phases
   ### Phase N — <name>
   - Goal, why now, dependencies
   - Items: id | change | files | LOC delta | risk | verify command
   ### ...
## 4. Deletion ledger (table: path | LOC | reason | funded by)
## 5. UI programme (in-Discord + dashboard, concrete)
## 6. Test strategy (what new tests, where, why these)
## 7. Enforcement gates (lint/biome/tsconfig/CI rules that prevent regression)
## 8. Rejected and Arbitration
## 9. Migration/rollout notes (DB migrations, breaking addon API changes)
```

## Hard constraints on your output

- Every severe item must cite a real `file:line` from a findings file. If two slices give
  different line numbers, re-open the file and use the correct one.
- No item may be "refactor for clarity". Each item must be a delete, a merge, a split with
  named files, a bug fix, or a new enforcement gate.
- Phases must be independently shippable and leave the repo green.
- Order by: (1) live breakage, (2) security, (3) data-loss, (4) debt that blocks later work,
  (5) debloat, (6) UI polish.
- Length: unbounded. Do not omit or compress items to satisfy a length limit. Dense tables over prose.

Your chat reply: at most 20 lines — phase count, total LOC delta expected, the 5 items you
put first, and anything you could not resolve.
