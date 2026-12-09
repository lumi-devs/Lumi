<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import { SnowflakePatternSource } from "#lib/snowflake.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  const ticket = $derived(data.ticket);
  const sla = $derived(ticket.sla);

  function statusTone(status: string): "ok" | "neutral" {
    return status === "open" ? "ok" : "neutral";
  }

  function priorityTone(priority: string): "danger" | "warn" | "neutral" {
    if (priority === "urgent") return "danger";
    return priority === "high" ? "warn" : "neutral";
  }

  function slaState(record: {
    firstResponseDueAt: string | null;
    firstResponseBreachedAt: string | null;
    resolutionDueAt: string | null;
    resolutionBreachedAt: string | null;
  }): "breached" | "within target" | "no target" {
    if (record.firstResponseBreachedAt || record.resolutionBreachedAt) {
      return "breached";
    }
    if (record.firstResponseDueAt || record.resolutionDueAt) {
      return "within target";
    }
    return "no target";
  }
</script>

<svelte:head>
  <title>{ticket.subject ?? "Ticket"} · Lumi dashboard</title>
</svelte:head>

<p class="muted">
  <a href="/guilds/{data.guild.id}/tickets">← All tickets</a>
</p>

<h2>{ticket.subject ?? `Ticket ${ticket.id}`}</h2>
<p class="muted">
  <Badge tone={statusTone(ticket.status)} text={ticket.status} />
  <Badge tone={priorityTone(ticket.priority)} text={ticket.priority} />
  <span>{ticket.categoryName ?? "No category"}</span>
</p>

<FormFeedback {form} />

<Panel>
  <h3>Details</h3>
  <Table caption="Ticket metadata" headers={["Field", "Value"]}>
    <tr>
      <th scope="row">Ticket</th>
      <td><code>{ticket.id}</code></td>
    </tr>
    <tr>
      <th scope="row">Channel</th>
      <td><code>{ticket.channelId}</code></td>
    </tr>
    <tr>
      <th scope="row">Opened by</th>
      <td>
        {ticket.openerName ?? "Unknown member"}
        <code>{ticket.userId}</code>
      </td>
    </tr>
    <tr>
      <th scope="row">Created</th>
      <td>{formatDate(ticket.createdAt)}</td>
    </tr>
    <tr>
      <th scope="row">Last activity</th>
      <td>{formatDate(ticket.lastActivityAt)}</td>
    </tr>
    <tr>
      <th scope="row">Assigned to</th>
      <td>
        {#if ticket.claimedBy}
          {ticket.assigneeName ?? "Unknown member"}
          <code>{ticket.claimedBy}</code>
          <span class="muted">
            since {formatDate(ticket.claimedAt)}
          </span>
        {:else}
          Unassigned
        {/if}
      </td>
    </tr>
    <tr>
      <th scope="row">First response</th>
      <td>
        {ticket.firstResponseAt
          ? formatDate(ticket.firstResponseAt)
          : "None yet"}
      </td>
    </tr>
    {#if ticket.closedAt}
      <tr>
        <th scope="row">Closed</th>
        <td>
          {formatDate(ticket.closedAt)}
          {#if ticket.closedBy}
            by {ticket.closedByName ?? "Unknown member"}
            <code>{ticket.closedBy}</code>
          {/if}
        </td>
      </tr>
      <tr>
        <th scope="row">Close reason</th>
        <td>{ticket.closeReason ?? "No reason given"}</td>
      </tr>
    {/if}
    {#if ticket.feedback !== null}
      <tr>
        <th scope="row">Feedback</th>
        <td>
          {ticket.feedback}/5
          {ticket.feedbackComment ? `— ${ticket.feedbackComment}` : ""}
        </td>
      </tr>
    {/if}
    {#if ticket.transcriptUrl}
      <tr>
        <th scope="row">Transcript</th>
        <td><a href={ticket.transcriptUrl}>Open transcript</a></td>
      </tr>
    {/if}
  </Table>
</Panel>

<Panel>
  <h3>SLA</h3>
  {#if ticket.slaError}
    <Notice tone="warn" live="status" title="SLA state unavailable">
      The bot did not return the SLA record: {ticket.slaError}.
    </Notice>
  {:else if !sla?.enabled}
    <p class="muted">SLA tracking is disabled for this server.</p>
  {:else if !sla.record}
    <p class="muted">No SLA record was stored for this ticket.</p>
  {:else}
    <p>
      <Badge
        tone={slaState(sla.record) === "breached"
          ? "danger"
          : slaState(sla.record) === "within target"
            ? "ok"
            : "neutral"}
        text={slaState(sla.record)}
      />
      <span class="muted">Priority {sla.record.priority}</span>
    </p>
    <Table caption="Ticket SLA targets" headers={["Target", "Due", "Breached"]}>
      <tr>
        <th scope="row">First response</th>
        <td>{formatDate(sla.record.firstResponseDueAt)}</td>
        <td>{formatDate(sla.record.firstResponseBreachedAt)}</td>
      </tr>
      <tr>
        <th scope="row">Resolution</th>
        <td>{formatDate(sla.record.resolutionDueAt)}</td>
        <td>{formatDate(sla.record.resolutionBreachedAt)}</td>
      </tr>
    </Table>
  {/if}
</Panel>

<Panel>
  <h3>Staff actions</h3>
  <p class="muted">
    The bot enforces ticket staff access, so an action outside your roles or
    permits is rejected instead of applied.
  </p>

  {#if ticket.status === "open"}
    <form method="POST" action="?/close" class="subpanel">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <input type="hidden" name="ticketId" value={ticket.id} />
      <div class="form-grid">
        <Field
          label="Close reason"
          for="ticket-close-reason"
          hint="Shown to staff and written to the transcript. Optional."
        >
          <input
            id="ticket-close-reason"
            name="reason"
            type="text"
            maxlength="400"
          />
        </Field>
        <Field label="Confirm closing this ticket" check>
          <input name="confirm" type="checkbox" required />
        </Field>
      </div>
      <div class="actions actions-spaced">
        <Button variant="danger" type="submit">Close ticket</Button>
      </div>
    </form>
  {:else}
    <form method="POST" action="?/reopen" class="subpanel">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <input type="hidden" name="ticketId" value={ticket.id} />
      <Field label="Confirm reopening this ticket" check>
        <input name="confirm" type="checkbox" required />
      </Field>
      <div class="actions actions-spaced">
        <Button type="submit">Reopen ticket</Button>
      </div>
    </form>
  {/if}

  {#if ticket.status === "open"}
    <form method="POST" action="?/assign" class="subpanel">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <input type="hidden" name="ticketId" value={ticket.id} />
      <div class="form-grid">
        <Field
          label="Assign to member ID"
          for="ticket-assignee"
          hint="A staff member of this category, or any member if you are a ticket admin."
        >
          <input
            id="ticket-assignee"
            name="assigneeId"
            type="text"
            inputmode="numeric"
            pattern={SnowflakePatternSource}
            required
          />
        </Field>
      </div>
      <div class="actions actions-spaced">
        <Button type="submit" variant="secondary">Assign</Button>
      </div>
    </form>
  {/if}

  <div class="actions actions-spaced subpanel">
    <form method="POST" action="?/claim">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <input type="hidden" name="ticketId" value={ticket.id} />
      <input type="hidden" name="mode" value="claim" />
      <Button type="submit" variant="secondary">Claim for me</Button>
    </form>
    <form method="POST" action="?/claim">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <input type="hidden" name="ticketId" value={ticket.id} />
      <input type="hidden" name="mode" value="release" />
      <Button type="submit" variant="ghost">Release</Button>
    </form>
    <form method="POST" action="?/unassign">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <input type="hidden" name="ticketId" value={ticket.id} />
      <Button type="submit" variant="ghost">Clear assignment</Button>
    </form>
  </div>
</Panel>

<Panel>
  <h3>Recent messages</h3>
  {#if ticket.messages.length === 0}
    <EmptyState
      title="No archived messages"
      description="The bot archives the thread when the ticket closes, or as members talk."
    />
  {:else}
    <p class="muted">
      Showing the last {ticket.messages.length} archived message{ticket.messages
        .length === 1
        ? ""
        : "s"}.
    </p>
    <Table
      caption="Most recent archived ticket messages"
      headers={["Author", "Message", "Sent"]}
    >
      {#each ticket.messages as message (message.id)}
        <tr>
          <td>
            {message.authorName}
            <code>{message.authorId}</code>
          </td>
          <td>
            {#if message.content}
              {message.content}
            {:else}
              <span class="muted">Attachment only</span>
            {/if}
            {#if message.attachmentCount > 0}
              <span class="muted">
                · {message.attachmentCount} attachment{message.attachmentCount ===
                1
                  ? ""
                  : "s"}
              </span>
            {/if}
          </td>
          <td>{formatDate(message.createdAt)}</td>
        </tr>
      {/each}
    </Table>
  {/if}
</Panel>

<Panel>
  <h3>Staff notes</h3>
  {#if ticket.notes.length === 0}
    <EmptyState
      title="No staff notes"
      description="Notes added with /ticket note appear here and in the transcript."
    />
  {:else}
    <Table
      caption="Most recent staff notes"
      headers={["Author", "Note", "Added"]}
    >
      {#each ticket.notes as note (note.id)}
        <tr>
          <td><code>{note.authorId}</code></td>
          <td>{note.content}</td>
          <td>{formatDate(note.createdAt)}</td>
        </tr>
      {/each}
    </Table>
  {/if}
</Panel>
