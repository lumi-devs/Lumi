import type { CardReply, CardSection } from "@lumi/ui";
import {
  confirmCard,
  formatTimestamp,
  makeErrorCard,
  makeInfoCard,
  makeSuccessCard,
  makeWarningCard,
} from "@lumi/ui";
import type { BackupRecord } from "../../shared/backup-store/index.js";
import { securityCard } from "../../shared/security.js";
import { countLabel } from "../../shared/ui-text.js";
import type { RestoreDrill } from "./drill.js";
import type {
  RestoreOutcome,
  RestoreProgress,
  RestoreSummary,
} from "./executor.js";
import { summarizeRestoreResults } from "./executor.js";
import type { RestoreOperation, RestorePlan, RestoreStage } from "./plan.js";

const StageLabels: Record<RestoreStage, string> = {
  roles: "Roles",
  categories: "Categories",
  channels: "Channels",
  overwrites: "Permissions",
  positions: "Order",
  prune: "Cleanup",
};

const SampleLimit = 4;

function operationGlyph(operation: RestoreOperation): string {
  switch (operation.kind) {
    case "role.create":
      return "+ Role";
    case "role.update":
      return "~ Role";
    case "role.delete":
      return "− Role";
    case "channel.create":
      return "+ Channel";
    case "channel.update":
      return "~ Channel";
    case "channel.delete":
      return "− Channel";
    default:
      return "•";
  }
}

function sampleLabel(operation: RestoreOperation): string | null {
  switch (operation.kind) {
    case "roles.positions":
    case "channels.positions":
    case "channel.overwrites":
      return null;
    default:
      return `${operationGlyph(operation)} "${operation.name}"`;
  }
}

function sampleOf(plan: RestorePlan, limit = SampleLimit): string[] {
  const sample: string[] = [];
  for (const operation of plan.operations) {
    if (sample.length >= limit) break;
    const label = sampleLabel(operation);
    if (label) sample.push(label);
  }
  return sample;
}

function planSections(plan: RestorePlan, prune: boolean): CardSection[] {
  const counts = plan.counts;
  const deletions = counts.rolesDeleted + counts.channelsDeleted;
  return [
    {
      label: "Changes",
      rows: [
        {
          label: "Roles",
          value: `${counts.rolesCreated} new · ${counts.rolesUpdated} updated · ${counts.unchangedRoles} unchanged`,
        },
        {
          label: "Categories",
          value: `${counts.categoriesCreated} new · ${counts.categoriesUpdated} updated`,
        },
        {
          label: "Channels",
          value: `${counts.channelsCreated} new · ${counts.channelsUpdated} updated · ${counts.unchangedChannels} unchanged`,
        },
        {
          label: "Overwrites",
          value: `${countLabel(counts.overwritesWritten, "channel overwrite")} · ${countLabel(counts.positionsChanged, "position")}`,
        },
        prune
          ? {
              label: "Deletions",
              value: deletions
                ? `${countLabel(counts.rolesDeleted, "role")} · ${countLabel(counts.channelsDeleted, "channel")}`
                : "None",
            }
          : {
              label: "Kept",
              value: `${countLabel(counts.extraRoles, "role")} · ${countLabel(counts.extraChannels, "channel")} outside the backup`,
            },
      ],
    },
  ];
}

function planFooter(plan: RestorePlan): string {
  if (plan.warnings.length === 0) return "";
  const extra =
    plan.warnings.length > 1
      ? ` (+${plan.warnings.length - 1} more in /backup verify)`
      : "";
  return `⚠ ${plan.warnings[0]}${extra}`;
}

export interface RestorePreviewOptions {
  readonly userId: string;
  readonly prune: boolean;
  /** Show Apply / Cancel buttons. */
  readonly actionable: boolean;
}

/** Dry-run diff, or the same diff with confirm buttons. */
export function restorePreviewCard(
  backup: BackupRecord,
  plan: RestorePlan,
  options: RestorePreviewOptions,
): CardReply {
  const sample = sampleOf(plan);
  const sections: CardSection[] = [
    {
      label: "Backup",
      rows: [
        { label: "ID", value: `\`${backup.id}\`` },
        { label: "Created", value: formatTimestamp(backup.createdAt, "R") },
        { label: "Reason", value: backup.reason },
      ],
    },
    ...planSections(plan, options.prune),
    {
      label: "Sample",
      rows:
        sample.length > 0
          ? sample
          : ["-# Nothing to change — the server already matches this backup."],
    },
  ];
  const footer = planFooter(plan);

  if (!options.actionable) {
    return makeInfoCard("Restore preview", sections, {
      footer:
        footer ||
        `Nothing has been changed. Apply with /backup restore id:${backup.id} confirm:true`,
    });
  }

  const action = options.prune ? "prune" : "confirm";
  return confirmCard("Restore this backup?", sections, {
    confirmId: `lumi:backup:${action}:${backup.id}:${options.userId}`,
    cancelId: `lumi:backup:cancel:${backup.id}:${options.userId}`,
    danger: options.prune,
    confirmLabel: options.prune ? "Restore and delete" : "Apply restore",
    cancelLabel: "Cancel",
    footer:
      footer ||
      (options.prune
        ? "Roles and channels outside the backup will be deleted."
        : "Nothing is deleted; roles and channels outside the backup are kept."),
  });
}

export function unsupportedBackupCard(
  backupId: string,
  version: number | null,
): CardReply {
  return makeErrorCard("Backup version not supported", [
    { label: "ID", value: `\`${backupId}\`` },
    { label: "Version", value: version === null ? "Unknown" : String(version) },
    {
      label: "Why",
      value:
        "This backup was written by a newer format than this bot can restore.",
    },
    {
      label: "Next",
      value: "Update the bot, then run `/backup verify` again.",
    },
  ]);
}

/** Findings-first view of the restore drill. */
export function restoreDrillCard(
  backup: BackupRecord,
  drill: RestoreDrill,
): CardReply {
  const errors = drill.findings.filter((f) => f.severity === "error");
  const warnings = drill.findings.filter((f) => f.severity === "warning");
  const infos = drill.findings.filter((f) => f.severity === "info");
  const ordered = [...errors, ...warnings, ...infos];
  const rows = [
    {
      label: "Result",
      value: drill.ok
        ? `Passed · ${countLabel(errors.length, "error")} · ${countLabel(warnings.length, "warning")}`
        : `Failed · ${countLabel(errors.length, "error")} · ${countLabel(warnings.length, "warning")}`,
    },
    ...ordered.slice(0, 4).map((finding) => ({
      label:
        finding.severity === "error"
          ? "Error"
          : finding.severity === "warning"
            ? "Warning"
            : "Note",
      value: finding.message,
    })),
  ];

  const sections: CardSection[] = [
    {
      label: "Backup",
      rows: [
        { label: "ID", value: `\`${backup.id}\`` },
        { label: "Created", value: formatTimestamp(backup.createdAt, "R") },
        {
          label: "Contents",
          value: `${drill.stats.roles} roles · ${drill.stats.channels} channels · ${drill.stats.overwrites} overwrites`,
        },
      ],
    },
    { label: "Checks", rows },
    {
      label: "Next",
      rows: [
        drill.ok
          ? `Review the changes with /backup restore id:${backup.id} dry_run:true`
          : "Fix the errors above; the restore would stop before it starts.",
        `-# ${ordered.length > rows.length - 1 ? `${ordered.length - (rows.length - 1)} more findings. ` : ""}Restoring never deletes unless prune is confirmed.`,
      ],
    },
  ];

  return drill.ok
    ? warnings.length > 0
      ? makeWarningCard("Backup verified with warnings", sections)
      : makeSuccessCard("Backup verified", sections)
    : makeErrorCard("Backup cannot be restored", sections);
}

export function restoreProgressCard(progress: RestoreProgress): CardReply {
  return makeInfoCard(
    "Restoring backup",
    [
      {
        rows: [
          {
            label: "Stage",
            value: `${StageLabels[progress.stage]} · ${progress.completed}/${progress.total} operations`,
          },
          { label: "Applied", value: countLabel(progress.applied, "operation") },
          {
            label: "Issues",
            value:
              progress.issues === 0
                ? "None"
                : countLabel(progress.issues, "operation"),
          },
          "-# Applying changes in batches to respect Discord rate limits.",
        ],
      },
    ],
    { footer: "You can keep using the server while this runs." },
  );
}

function summarySections(
  backupId: string,
  snapshotId: string | null,
  summary: RestoreSummary,
  outcome: RestoreOutcome,
  actorId: string,
): CardSection[] {  const issues = [...summary.failed, ...summary.skipped];
  return [
    {
      label: "Backup",
      rows: [
        { label: "Restored by", value: `<@${actorId}>` },
        { label: "ID", value: `\`${backupId}\`` },
        {
          label: "Rollback",
          value: snapshotId
            ? `Pre-restore snapshot \`${snapshotId}\``
            : "No snapshot was stored",
        },
      ],
    },
    {
      label: "Applied",
      rows: [
        {
          label: "Roles",
          value: `${summary.rolesCreated} created · ${summary.rolesUpdated} updated · ${summary.rolesDeleted} deleted`,
        },
        {
          label: "Channels",
          value: `${summary.channelsCreated} created · ${summary.channelsUpdated} updated · ${summary.channelsDeleted} deleted`,
        },
        {
          label: "Total",
          value: countLabel(summary.applied, "operation"),
        },
        ...(outcome.warnings.length > 0
          ? [{ label: "Warnings", value: countLabel(outcome.warnings.length, "warning") }]
          : []),
      ],
    },
    {
      label: "Issues",
      rows:
        issues.length === 0
          ? ["Nothing was skipped or failed."]
          : [
              ...(outcome.aborted && outcome.abortReason
                ? [{ label: "Stopped", value: outcome.abortReason }]
                : []),
              ...issues.slice(0, 4).map((issue) => ({
                label: issue.status === "failed" ? "Failed" : "Skipped",
                value: `${issue.name} — ${issue.detail}`,
              })),
              ...(issues.length > 4
                ? [`-# ${issues.length - 4} more in the security log.`]
                : []),
            ],
    },
  ];
}

export function restoreSummaryCard(
  backupId: string,
  snapshotId: string | null,
  outcome: RestoreOutcome,
  actorId: string,
): CardReply {
  const summary = summarizeRestoreResults(outcome.results);
  const sections = summarySections(
    backupId,
    snapshotId,
    summary,
    outcome,
    actorId,
  );
  const problems = summary.failed.length + summary.skipped.length;
  if (outcome.aborted) {
    return makeErrorCard("Restore stopped", sections, {
      footer: snapshotId
        ? `Roll back with /backup restore id:${snapshotId} confirm:true`
        : undefined,
    });
  }
  return problems > 0
    ? makeWarningCard("Restore finished with issues", sections, {
        footer: snapshotId
          ? `Undo with /backup restore id:${snapshotId} confirm:true`
          : undefined,
      })
    : makeSuccessCard("Restore finished", sections, {
        footer: snapshotId ? `Rollback snapshot: ${snapshotId}` : undefined,
      });
}

/** The same report, addressed to the security log channel. */
export function restoreLogCard(
  backupId: string,
  snapshotId: string | null,
  outcome: RestoreOutcome,
  actorId: string,
): CardReply {
  const summary = summarizeRestoreResults(outcome.results);
  const problems = summary.failed.length + summary.skipped.length;
  const title = outcome.aborted
    ? "Backup restore stopped"
    : problems > 0
      ? "Backup restored with issues"
      : "Backup restored";
  return securityCard(
    title,
    summarySections(backupId, snapshotId, summary, outcome, actorId),
    {
      accent: outcome.aborted ? "danger" : problems > 0 ? "warning" : "success",
    },
  );
}
