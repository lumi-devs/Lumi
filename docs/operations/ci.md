# Continuous integration

The workflows live in `.github/workflows/` and every third-party action is
pinned to a commit SHA. Renovate keeps those SHAs and the npm dependencies up to
date through weekly pull requests.

## Pull requests and branch pushes

`ci.yml` runs on pushes to `main`, `v2/develop`, `develop`, and `release/*`, and
on pull requests targeting the first three.

| Job                              | What it does                                                                                                  |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| `lint-and-typecheck`             | Biome, `tsc`, dashboard typecheck, dashboard build.                                                           |
| `unit-tests`                     | The Vitest suite without services.                                                                            |
| `database-tests`                 | The full suite with PostgreSQL 18 and Redis 8 service containers, migrations applied first, coverage enabled. |
| `migration-verify`               | Applies every migration to an empty database, then fails if the migrated schema drifts from `schema.prisma`.  |
| `build`                          | Bot and dashboard bundles.                                                                                    |
| `docker-bot`, `docker-dashboard` | Multi-arch image builds; pushes only outside pull requests.                                                   |
| `security-scan`                  | Trivy SARIF upload and `bun audit --audit-level=high`.                                                        |

On pull requests from forks the coverage upload step is skipped, so the
database job does not need write access.

## Coverage

`database-tests` runs `bun run test:coverage`. The thresholds in
`vitest.config.ts` are a floor, not a target: when coverage rises, raise them.
Coverage is uploaded to the repository's code-quality view.

## Supply chain

- `codeql.yml` analyzes JavaScript and TypeScript on pull requests, branch
  pushes, and a weekly schedule.
- `zizmor.yml` audits the workflow files themselves whenever `.github/**`
  changes.
- Every `actions/checkout` sets `persist-credentials: false`.
- Bun's install cache is restored from `bun.lock` by the
  `.github/actions/setup-bun-env` composite action.

## Manual runs

`load-test.yml` is `workflow_dispatch` only. Pass the base URL of a running
deployment; the job runs `tests/load/load.ts` and uploads the JSON result. See
[testing](../../agents/conventions/testing.md) for the local invocation.

The synthetic-guild harness (`tests/load/synthetic.ts`) is local-only: it needs
a disposable PostgreSQL and Redis, seeds rows, and cleans them up. CI does not
run it. See [load-testing.md](./load-testing.md) for flags, guardrails, and the
measured 1k/10k results.

## Releases

`release.yml` runs only on `v*` tags. It verifies the commit, publishes both
images to GHCR for `linux/amd64` and `linux/arm64`, and creates the GitHub
release. See [deployment](./deployment.md#publishing-a-release) for the tag
scheme.
