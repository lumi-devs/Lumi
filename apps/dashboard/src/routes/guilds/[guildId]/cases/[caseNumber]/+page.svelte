<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  const detail = $derived(data.detail);
  const record = $derived(detail.case);
  const appeal = $derived(detail.appeal);

  function stateTone(): "ok" | "warn" | "neutral" {
    if (record.archived) return "warn";
    return record.active ? "ok" : "neutral";
  }

  function stateText(): string {
    const state = record.active ? "active" : "closed";
    return record.archived ? `archived · ${state}` : state;
  }

  function appealTone(status: string): "ok" | "warn" | "danger" | "neutral" {
    if (status === "open") return "warn";
    if (status === "revoked") return "danger";
    if (status === "upheld") return "neutral";
    return "ok";
  }

  function metadataText(value: unknown): string {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
</script>

<svelte:head>
  <title>Case #{record.caseNumber} · Lumi dashboard</title>
</svelte:head>

<p class="muted">
  <a href="/guilds/{data.guild.id}/cases">← All cases</a>
</p>

<h2>Case #{record.caseNumber}</h2>
<p class="muted">
  <Badge tone={stateTone()} text={stateText()} />
  <span>{record.typeLabel}</span>
</p>

<FormFeedback {form} />

<Panel>
  <h3>Details</h3>
  <Table caption="Moderation case metadata" headers={["Field", "Value"]}>
    <tr>
      <th scope="row">Type</th>
      <td>{record.typeLabel} <code>{record.type}</code></td>
    </tr>
    <tr>
      <th scope="row">Target</th>
      <td><code>{record.targetId}</code></td>
    </tr>
    <tr>
      <th scope="row">Moderator</th>
      <td><code>{record.moderatorId}</code></td>
    </tr>
    <tr>
      <th scope="row">Reason</th>
      <td>{record.reason ?? "No reason recorded"}</td>
    </tr>
    <tr>
      <th scope="row">Created</th>
      <td>{formatDate(record.createdAt)}</td>
    </tr>
    <tr>
      <th scope="row">Updated</th>
      <td>{formatDate(record.updatedAt)}</td>
    </tr>
    {#if record.expiresAt}
      <tr>
        <th scope="row">Expires</th>
        <td>{formatDate(record.expiresAt)}</td>
      </tr>
    {/if}
    {#if detail.link}
      <tr>
        <th scope="row">Channel</th>
        <td><code>{detail.link.channelId}</code></td>
      </tr>
      {#if detail.link.messageId}
        <tr>
          <th scope="row">Linked message</th>
          <td>
            <a href={detail.link.url ?? "#"}>Open in Discord</a>
            <code>{detail.link.messageId}</code>
          </td>
        </tr>
      {/if}
    {/if}
  </Table>

  <details class="metadata">
    <summary>Case metadata</summary>
    <pre>{metadataText(record.metadata)}</pre>
  </details>
</Panel>

<Panel>
  <h3>Appeal</h3>
  {#if appeal}
    <p class="muted">
      <Badge tone={appealTone(appeal.status)} text={appeal.status} />
      {#if appeal.decidedAt}
        decided {formatDate(appeal.decidedAt)}
        {#if appeal.decidedBy}by <code>{appeal.decidedBy}</code>{/if}
      {:else}
        opened {formatDate(appeal.createdAt)}
      {/if}
    </p>
    <Table caption="Appeal state for this case" headers={["Field", "Value"]}>
      <tr>
        <th scope="row">Appellant</th>
        <td><code>{appeal.userId}</code></td>
      </tr>
      <tr>
        <th scope="row">Appeal reason</th>
        <td>{appeal.reason}</td>
      </tr>
      {#if appeal.decisionReason}
        <tr>
          <th scope="row">Decision reason</th>
          <td>{appeal.decisionReason}</td>
        </tr>
      {/if}
    </Table>
    {#if appeal.status === "open"}
      <p class="muted">
        Decide this appeal from the <a
          href="/guilds/{data.guild.id}/appeals">appeals page</a
        >.
      </p>
    {/if}
  {:else}
    <Notice tone="info" live="off" title="No appeal">
      {detail.appealsConfigured
        ? "The target has not appealed this case."
        : "Appeals are not configured for this server."}
    </Notice>
  {/if}
</Panel>

<Panel>
  <h3>Case actions</h3>
  <p class="muted">
    Archiving hides a case from default lists in Discord. It stays searchable
    and can be restored at any time.
  </p>

  {#if record.archived}
    <form method="POST" action="?/unarchive" class="subpanel">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <Field label="Confirm unarchiving this case" check>
        <input name="confirm" type="checkbox" required />
      </Field>
      <div class="actions actions-spaced">
        <Button type="submit" variant="secondary">Unarchive case</Button>
      </div>
    </form>
  {:else}
    <form method="POST" action="?/archive" class="subpanel">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <Field label="Confirm archiving this case" check>
        <input name="confirm" type="checkbox" required />
      </Field>
      <div class="actions actions-spaced">
        <Button type="submit" variant="danger">Archive case</Button>
      </div>
    </form>
  {/if}
</Panel>

<style>
  .metadata {
    margin-top: var(--space-3);
  }

  .metadata pre {
    max-height: 320px;
    overflow: auto;
  }
</style>
