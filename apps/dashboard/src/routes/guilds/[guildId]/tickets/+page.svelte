<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data } = $props();

  const filters = $derived(data.filters);

  function statusTone(status: string): "ok" | "neutral" {
    return status === "open" ? "ok" : "neutral";
  }

  function priorityTone(priority: string): "danger" | "warn" | "neutral" {
    if (priority === "urgent") return "danger";
    return priority === "high" ? "warn" : "neutral";
  }
</script>

<svelte:head>
  <title>Tickets · Lumi dashboard</title>
</svelte:head>

<h2>Tickets</h2>
<p class="muted">
  Every ticket the bot has recorded for this server. Open a ticket to read the
  archived conversation and change its state.
</p>

<Panel>
  <h3>Filters</h3>
  <form method="GET" class="form-grid">
    <Field label="Status" for="ticket-status">
      <select id="ticket-status" name="status">
        <option value="open" selected={filters.status === "open"}>Open</option>
        <option value="closed" selected={filters.status === "closed"}>
          Closed
        </option>
        <option value="all" selected={filters.status === "all"}>All</option>
      </select>
    </Field>
    <Field label="Category" for="ticket-category">
      <select id="ticket-category" name="category">
        <option value="">Any category</option>
        {#each data.categories as category (category.id)}
          <option
            value={category.id}
            selected={filters.categoryId === category.id}
          >
            {category.name}
          </option>
        {/each}
      </select>
    </Field>
    <Field label="Priority" for="ticket-priority">
      <select id="ticket-priority" name="priority">
        <option value="">Any priority</option>
        <option value="urgent" selected={filters.priority === "urgent"}>
          Urgent
        </option>
        <option value="high" selected={filters.priority === "high"}>High</option>
        <option value="normal" selected={filters.priority === "normal"}>
          Normal
        </option>
        <option value="low" selected={filters.priority === "low"}>Low</option>
      </select>
    </Field>
    <Field label="Only unassigned tickets" check>
      <input
        name="unassigned"
        type="checkbox"
        value="1"
        checked={filters.unassigned}
      />
    </Field>
    <div class="actions">
      <Button type="submit" variant="secondary">Apply filters</Button>
      <Button href="/guilds/{data.guild.id}/tickets" variant="ghost">
        Reset
      </Button>
    </div>
  </form>
</Panel>

<Panel>
  <h3>{data.total} ticket{data.total === 1 ? "" : "s"}</h3>
  {#if data.tickets.length === 0}
    <EmptyState
      title="No tickets match these filters"
      description="Change the filters, or wait for members to open a ticket."
    />
  {:else}
    <Table
      caption="Tickets for this server"
      headers={["Ticket", "Opener", "Category", "Status", "Priority", "Assigned", "Last activity", ""]}
    >
      {#each data.tickets as ticket (ticket.id)}
        <tr>
          <td>
            <a href="/guilds/{data.guild.id}/tickets/{ticket.id}">
              {ticket.subject ?? ticket.id}
            </a>
          </td>
          <td><code>{ticket.userId}</code></td>
          <td>{ticket.categoryName ?? "No category"}</td>
          <td><Badge tone={statusTone(ticket.status)} text={ticket.status} /></td>
          <td>
            <Badge
              tone={priorityTone(ticket.priority)}
              text={ticket.priority}
            />
          </td>
          <td>
            {#if ticket.claimedBy}
              <code>{ticket.claimedBy}</code>
            {:else}
              Unassigned
            {/if}
          </td>
          <td>{formatDate(ticket.lastActivityAt)}</td>
          <td class="actions">
            <Button
              href="/guilds/{data.guild.id}/tickets/{ticket.id}"
              variant="secondary"
              size="sm"
            >
              Open
            </Button>
          </td>
        </tr>
      {/each}
    </Table>
    {#if data.totalPages > 1}
      <div class="pagination">
        <span>Page {data.page} of {data.totalPages}</span>
        <span class="actions">
          {#if data.prevHref}
            <Button href={data.prevHref} variant="secondary" size="sm">
              Previous
            </Button>
          {/if}
          {#if data.nextHref}
            <Button href={data.nextHref} variant="secondary" size="sm">
              Next
            </Button>
          {/if}
        </span>
      </div>
    {/if}
  {/if}
</Panel>

<Notice tone="info" live="off" title="Actions need ticket staff access">
  Closing, reopening, assigning, and claiming are checked by the bot against the
  ticket staff roles, the tickets.manage permit, and ticket administration.
</Notice>
