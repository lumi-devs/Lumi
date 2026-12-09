<script lang="ts">
  import { AppealDecisionOptions } from "#lib/moderation.js";
  import { formatDate } from "#lib/format.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  function statusTone(status: string): "ok" | "warn" | "danger" | "neutral" {
    if (status === "open") return "warn";
    if (status === "revoked") return "danger";
    if (status === "upheld") return "neutral";
    return "ok";
  }
</script>

<svelte:head>
  <title>Appeals · Lumi dashboard</title>
</svelte:head>

<h2>Appeals</h2>
<p class="muted">
  Appeals opened by members from Discord. Deciding an appeal reverses the
  punishment for reduce and revoke; uphold leaves it active.
</p>

<FormFeedback {form} />

{#if data.error}
  <Notice tone="error" live="status" title="Appeals unavailable">
    {data.error}
  </Notice>
{/if}

<Panel>
  <div class="actions">
    <Button
      href={data.openHref}
      variant={data.status === "open" ? "primary" : "secondary"}
      size="sm"
    >
      Open
    </Button>
    <Button
      href={data.decidedHref}
      variant={data.status === "decided" ? "primary" : "secondary"}
      size="sm"
    >
      Decided
    </Button>
  </div>
</Panel>

<Panel>
  <h3>{data.status === "open" ? "Open appeals" : "Decided appeals"}</h3>
  {#if data.rows.length === 0}
    <EmptyState
      title="No appeals here"
      description={data.status === "open"
        ? "New appeals appear when a member appeals a punishment with /appeal."
        : "No appeal has been decided yet."}
    />
  {:else}
    <Table
      caption="Moderation appeals for this server"
      headers={["Case", "Member", "Status", "Opened", "Decided", "Actions"]}
    >
      {#each data.rows as appeal (appeal.caseId)}
        <tr>
          <td>
            <a href="/guilds/{data.guild.id}/cases/{appeal.caseNumber}">
              #{appeal.caseNumber}
            </a>
          </td>
          <td><code>{appeal.userId}</code></td>
          <td>
            <Badge tone={statusTone(appeal.status)} text={appeal.status} />
            {#if appeal.decisionReason}
              <div class="muted">{appeal.decisionReason}</div>
            {/if}
          </td>
          <td>{formatDate(appeal.createdAt)}</td>
          <td>
            {#if appeal.decidedAt}
              {formatDate(appeal.decidedAt)}
              {#if appeal.decidedBy}
                <div class="muted">by <code>{appeal.decidedBy}</code></div>
              {/if}
            {:else}
              —
            {/if}
          </td>
          <td>
            {#if appeal.status === "open"}
              <details>
                <summary>Decide</summary>
                <form method="POST" action="?/decide" class="subpanel">
                  <input
                    type="hidden"
                    name="_csrf"
                    value={data.csrfToken ?? ""}
                  />
                  <input
                    type="hidden"
                    name="caseNumber"
                    value={appeal.caseNumber}
                  />
                  <div class="form-grid">
                    <Field label="Decision" for="appeal-decision-{appeal.caseId}">
                      <select
                        id="appeal-decision-{appeal.caseId}"
                        name="decision"
                      >
                        {#each AppealDecisionOptions as option (option.value)}
                          <option value={option.value}>{option.label}</option>
                        {/each}
                      </select>
                    </Field>
                    <Field
                      label="Decision reason"
                      for="appeal-reason-{appeal.caseId}"
                      hint="Stored on the case and the appeal record. Optional."
                    >
                      <input
                        id="appeal-reason-{appeal.caseId}"
                        name="reason"
                        type="text"
                        maxlength="512"
                      />
                    </Field>
                    <Field label="Confirm this decision" check>
                      <input name="confirm" type="checkbox" required />
                    </Field>
                  </div>
                  <div class="actions actions-spaced">
                    <Button type="submit">Record decision</Button>
                  </div>
                </form>
              </details>
            {:else}
              <span class="muted">—</span>
            {/if}
          </td>
        </tr>
      {/each}
    </Table>
    {#if data.nextHref}
      <div class="pagination">
        <span>More appeals may follow.</span>
        <Button href={data.nextHref} variant="secondary" size="sm">
          Next page
        </Button>
      </div>
    {/if}
  {/if}
</Panel>

<Notice tone="info" live="off" title="Decisions need mod.manage or an admin permit">
  The bot re-checks moderator membership and the permit chain before reversing a
  punishment, and a repeated decision returns the stored outcome instead of
  reversing twice.
</Notice>
