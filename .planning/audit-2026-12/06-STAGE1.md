# Stage 1 — Area Consolidation Instructions

You are one of four consolidators. Your job is NOT to write the plan. Your job is to turn
raw slice findings into a **normalized, deduplicated, decision-ready ledger** for your area.

## Owner decisions already locked (do not re-litigate)

1. Addon "sandbox" becomes **advisory guidelines + honest docs**. No claim of enforcement.
2. Delete dead/duplicate code, **and reimplement weak features properly** (don't just delete
   a weak feature unless it has no owner value at all).
3. **Aggressive package restructure** allowed: delete `@lumi/foundation`, `@lumi/clustering`,
   `@lumi/audio`; split `@lumi/db`, `@lumi/cache`; split contracts out of `@lumi/module-kit`.
4. Dashboard: **all writes via RPC**, Prisma read-only.
5. Addon API may break: bump to **`apiVersion: 3`**.
6. Net LOC must go **down**: deletions fund additions.
7. Components V2 only, `EmbedBuilder` stays at zero, `GuildModule` is sole enablement truth.
8. **Zero backwards compatibility.** No deprecation shims, no legacy aliases, no dual-read,
   no `apiVersion: 2` support, no fallback paths, no "keep both for now". Every item must be
   recast as *delete the old path and update all callers in the same change*.

## Method

- Read every findings file assigned to you, fully.
- **Merge duplicates.** The same defect often appears in 2-6 slices (e.g. permit
  re-implementation, `setCachedConfig` copies, `services.helpers` Prisma exposure,
  per-message DB writes, task-per-cluster bugs). One row per real defect, all locations.
- **Drop**: taste, renames, "consider splitting", speculation, anything without a real
  `path:line`.
- **Flag conflicts** inside your area: where two slices recommend incompatible fixes, pick one
  and write the reason in one clause.
- Prefer including a defect once at its **highest** justified severity, and say in the row
  which slice argued lower/higher.

## Output contract

Write ONE file, given by your prompt, with exactly this shape:

```md
# <area> — consolidated ledger
Files read: N | Raw findings: N | Canonical items: N

## A. Verified live breakage (feature cannot work)
| id | defect | where | evidence | fix | LOC |

## B. Security & data-integrity
| id | defect | where | impact | fix | LOC |

## C. Correctness & concurrency
| id | defect | where | impact | fix | LOC |

## D. Performance
| id | defect | where | cost | fix | LOC |

## E. Coherence — one concern, N implementations
| id | concern | all locations | canonical choice | what must change | LOC |

## F. Bloat & deletions
| path | LOC | why safe | risk |

## G. UI / UX
| id | problem | where | fix |

## H. Structural changes (splits/merges/package moves)
| id | change | from → to | LOC delta | risk |

## I. Conflicts & judgement calls
- ...

## J. Unique high-value items other areas must not miss
- ...
```

Rules: ids are stable slugs (`sec-antinuke-fail-open`). LOC columns are signed estimates
(`-350`, `+40`). No prose paragraphs except sections I and J. Length: unbounded — do not compress or omit items to fit a limit.
