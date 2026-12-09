---
description: "How Lumi CI works: pull request jobs, database tests and coverage, migration drift checks, supply-chain scans, manual load tests, and release publishing."
---

# Continuous integration

Lumi runs its checks in GitHub Actions. The workflows live in `.github/workflows/`, every third-party
action is pinned to a commit SHA, and Renovate keeps those SHAs and npm dependencies current through
weekly pull requests.

## Pull requests and branch pushes

`ci.yml` runs on pushes to `main`, `v2/develop`, `develop`, and `release/*`, and on pull requests
targeting the first three branches.

| Job                              | What it does                                                                                                |
| :------------------------------- | :---------------------------------------------------------------------------------------------------------- |
| `lint-and-typecheck`             | Biome, `tsc`, dashboard typecheck, and the dashboard build                                                  |
| `unit-tests`                     | The Vitest suite without database or Redis services                                                         |
| `database-tests`                 | The full suite against PostgreSQL 18 and Redis 8, with migrations applied first and coverage enabled        |
| `migration-verify`               | Applies every migration to an empty database, then fails if the migrated schema drifts from `schema.prisma` |
| `build`                          | Bot and dashboard bundles                                                                                   |
| `docker-bot`, `docker-dashboard` | Multi-architecture image builds; they push only outside pull requests                                       |
| `security-scan`                  | Trivy SARIF upload and `bun audit --audit-level=high`                                                       |

The coverage upload step is skipped for pull requests from forks, so a fork does not need write access
to the repository's code-quality view.

## Test coverage

`database-tests` runs `bun run test:coverage`. The thresholds in `vitest.config.ts` are a floor, not a
target: statements 40, branches 31, functions 46, and lines 41. When coverage rises, raise the
threshold. Coverage is uploaded to the repository's code-quality view.

A coverage failure is a test failure. Do not lower a threshold to make a change pass; add tests for the
new path instead.

## Supply chain

- `codeql.yml` analyzes JavaScript and TypeScript on pull requests, branch pushes, and a weekly
  schedule.
- `zizmor.yml` audits the workflow files themselves whenever `.github/**` changes.
- Every `actions/checkout` sets `persist-credentials: false`.
- Bun's install cache is restored from `bun.lock` by the `.github/actions/setup-bun-env` composite
  action.

Trivy scans the filesystem for known vulnerabilities and uploads SARIF to the repository security tab.
`bun audit` fails at high severity, so a vulnerable dependency blocks the pull request until it is
updated.

## Manual load-test runs

`load-test.yml` is `workflow_dispatch` only. Pass the base URL of a running deployment; the job runs
`tests/load/load.ts` and uploads the JSON result. See [load testing](./load-testing.md) for the local
invocation and flags.

The synthetic-guild harness (`tests/load/synthetic.ts`) is local-only: it needs a disposable PostgreSQL
and Redis, seeds rows, and cleans them up. CI does not run it. The same page covers its guardrails and
the recorded 1k and 10k results.

## Release publishing

`release.yml` runs only on `v*` tags. It verifies the tagged commit with the typecheck and test suite,
publishes both images to GHCR for `linux/amd64` and `linux/arm64`, and creates the GitHub release.
Prerelease tags contain a hyphen, such as `v2.1.0-rc.1`, and do not move `latest`. The tag scheme is in
[deployment](./deployment.md#publishing-a-release).
