<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data } = $props();

  const report = $derived(data.report);

  const KindLabels: Record<string, string> = {
    action_without_case: "Action without case",
    case_without_action: "Case without action",
    executor_mismatch: "Executor mismatch",
  };

  function kindTone(kind: string): "warn" | "danger" | "neutral" {
    if (kind === "action_without_case") return "danger";
    return kind === "executor_mismatch" ? "neutral" : "warn";
  }
</script>

<svelte:head>
  <title>Audit reconciliation · Lumi dashboard</title>
</svelte:head>

<h2>Audit reconciliation</h2>
<p class="muted">
  The moderation audit-reconcile task compares Discord audit-log entries with
  recorded cases. It never mutates cases; drift is reported here and in the
  modlog channel.
</p>

{#if data.error}
  <Notice tone="error" live="status" title="Reconciliation unavailable">
    {data.error}
  </Notice>
{/if}

{#if !report}
  <Panel>
    <EmptyState
      title="No reconciliation report yet"
      description="Enable reconciliation in the moderation config and wait for the task to run."
    />
  </Panel>
{:else}
  <div class="stats">
    <div class="stat">
      <strong>{report.driftCount}</strong>
      <span>Drift items in the last run</span>
    </div>
    <div class="stat">
      <strong>{formatDate(report.generatedAt)}</strong>
      <span>Last run</span>
    </div>
    <div class="stat">
      <strong>{report.windowMinutes} min</strong>
      <span>Audit window</span>
    </div>
    <div class="stat">
      <strong>{report.items.length}</strong>
      <span>Items shown</span>
    </div>
  </div>

  <Panel>
    <h3>Last report</h3>
    {#if report.items.length === 0}
      <Notice tone="success" live="off" title="No drift">
        The last reconciliation run found no difference between the audit log
        and recorded cases.
      </Notice>
    {:else}
      <p class="muted">
        Window {formatDate(report.windowStart)} to {formatDate(report.windowEnd)}.
        {#if report.truncated}
          Showing the first {report.items.length} of {report.driftCount} items.
        {/if}
      </p>
      <Table
        caption="Audit-log drift items from the latest reconciliation run"
        headers={["Kind", "Action", "Target", "Case", "Moderator", "Executor", "At", "Detail"]}
      >
        {#each report.items as item, index (`${item.kind}-${item.targetId}-${index}`)}
          <tr>
            <td>
              <Badge
                tone={kindTone(item.kind)}
                text={KindLabels[item.kind] ?? item.kind}
              />
            </td>
            <td>{item.action}</td>
            <td><code>{item.targetId}</code></td>
            <td>
              {#if item.caseNumber !== undefined}
                <a href="/guilds/{data.guild.id}/cases/{item.caseNumber}">
                  #{item.caseNumber}
                </a>
              {:else}
                —
              {/if}
            </td>
            <td>
              {#if item.moderatorId}
                <code>{item.moderatorId}</code>
              {:else}
                —
              {/if}
            </td>
            <td>
              {#if item.executorId}
                <code>{item.executorId}</code>
              {:else}
                —
              {/if}
            </td>
            <td>{formatDate(item.at)}</td>
            <td>{item.detail}</td>
          </tr>
        {/each}
      </Table>
    {/if}
  </Panel>
{/if}
