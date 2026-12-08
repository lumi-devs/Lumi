# Archived scout reports (2026-11-25)

These six reports were written on 2026-11-25 against `v2/develop` at commit
`898c7a7aa25141718f686fe321826b5bbedb5933`. They are kept for history only. Several of their claims
are already wrong: `src/container.ts` never existed, `@lumi/logger` never existed, and the admin
registry they reference was deleted.

| File | What it covered |
| :--- | :--- |
| `scout-root-config.md` | Root configuration, build tooling, environment, and scripts. |
| `scout-src-core.md` | `src/index.ts`, `src/core/`, and `src/admin/`. |
| `scout-apps-structure.md` | `apps/` layout, boot lifecycle, and shared code. |
| `scout-lumi-addons.md` | The separate `lumi-addons` repository and its 11 add-ons. |
| `scout-wt-lumi.md` | Diff between the `wt-lumi` worktree (`wt/fixes`) and `lumi-v2`. |
| `scout-existing-agents.md` | Synthesis of the agent documentation across three trees. |

The current contracts live in `AGENTS.md`, `agents/architecture/`, and `docs/`. Findings from the
2026-12 review are in the parent `findings/` directory.
