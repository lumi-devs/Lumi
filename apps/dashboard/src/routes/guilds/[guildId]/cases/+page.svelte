<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data } = $props();

  type Entry = (typeof data.entries)[number];

  let selected = $state<Entry | null>(null);
  let copied = $state<string | null>(null);

  function changesText(value: unknown): string {
    if (value === null || value === undefined) return "";
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  function pageHref(page: number): string {
    const params = new URLSearchParams();
    if (data.filters.action) params.set("action", data.filters.action);
    if (data.filters.q) params.set("q", data.filters.q);
    if (data.filters.userId) params.set("userId", data.filters.userId);
    if (data.filters.targetId) params.set("targetId", data.filters.targetId);
    if (page > 1) params.set("page", String(page));
    const query = params.toString();
    return query ? `?${query}` : "?";
  }

  async function copy(value: string, label: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      copied = label;
      setTimeout(() => {
        if (copied === label) copied = null;
      }, 2000);
    } catch {
      copied = "Could not copy to clipboard";
    }
  }

  function runAction(value: string, entry: Entry): void {
    if (!value) return;
    if (value === "view") selected = entry;
    else if (value === "copy-case")
      void copy(String(entry.id), "Case ID copied");
    else if (value === "copy-user") void copy(entry.userId, "User ID copied");
    else if (value === "copy-target" && entry.targetId)
      void copy(entry.targetId, "Target ID copied");
  }
</script>

<h2>Cases &amp; audit</h2>
<p class="muted">Read-only log of moderation cases and dashboard changes.</p>

{#if copied}
  <Notice tone="success" live="status">{copied}</Notice>
{/if}

<Panel>
  <form method="GET" action="?">
    <div class="form-grid">
      <Field label="Action" for="f-action">
        <select id="f-action" name="action">
          <option value="">All actions</option>
          {#each data.actions as action (action)}
            <option value={action} selected={data.filters.action === action}>
              {action}
            </option>
          {/each}
        </select>
      </Field>
      <Field
        label="Action contains"
        for="f-q"
        hint="Optional. For example mod.ban."
      >
        <input
          id="f-q"
          name="q"
          type="text"
          maxlength="100"
          value={data.filters.q}
        />
      </Field>
      <Field label="User ID" for="f-user">
        <input
          id="f-user"
          name="userId"
          type="text"
          inputmode="numeric"
          value={data.filters.userId}
          placeholder="123456789012345678"
        />
      </Field>
      <Field label="Target ID" for="f-target">
        <input
          id="f-target"
          name="targetId"
          type="text"
          inputmode="numeric"
          value={data.filters.targetId}
        />
      </Field>
    </div>
    <div class="actions actions-spaced">
      <Button type="submit">Apply filters</Button>
      <Button variant="secondary" href="?">Clear filters</Button>
    </div>
  </form>
</Panel>

{#if selected}
  <Panel>
    <div class="actions actions-split">
      <h3>Case #{selected.id}</h3>
      <Button variant="secondary" size="sm" onclick={() => (selected = null)}>
        Close details
      </Button>
    </div>
    <dl class="detail-list">
      <dt>Action</dt>
      <dd><code>{selected.action}</code></dd>
      <dt>When</dt>
      <dd>{formatDate(selected.createdAt)}</dd>
      <dt>User</dt>
      <dd><code>{selected.userId}</code></dd>
      <dt>Target</dt>
      <dd>
        {#if selected.targetId}
          <code>{selected.targetId}</code>
          {#if selected.targetType}
            <span class="muted">({selected.targetType})</span>
          {/if}
        {:else}
          —
        {/if}
      </dd>
      <dt>Changes</dt>
      <dd>
        {#if selected.changes}
          <pre>{changesText(selected.changes)}</pre>
        {:else}
          —
        {/if}
      </dd>
    </dl>
  </Panel>
{/if}

<Panel>
  <p class="muted">
    {data.total} entries · page {data.page} of {data.totalPages}
  </p>
  {#if data.entries.length === 0}
    <EmptyState
      title="No entries match these filters"
      description="Clear the filters to see every case, or widen the action filter."
    >
      <Button variant="secondary" href="?">Clear filters</Button>
    </EmptyState>
  {:else}
    <Table
      caption="Cases and audit entries"
      headers={["When", "Action", "User", "Target", "Changes", "Actions"]}
    >
      {#each data.entries as entry (entry.id)}
        <tr>
          <td>{formatDate(entry.createdAt)}</td>
          <td><code>{entry.action}</code></td>
          <td><code>{entry.userId}</code></td>
          <td>
            {#if entry.targetId}
              <code>{entry.targetId}</code>
              {#if entry.targetType}<div class="muted">
                  {entry.targetType}
                </div>{/if}
            {:else}
              —
            {/if}
          </td>
          <td>
            {#if entry.changes}
              <details>
                <summary>View</summary>
                <pre>{changesText(entry.changes)}</pre>
              </details>
            {:else}
              —
            {/if}
          </td>
          <td>
            <select
              class="inline-select"
              aria-label="Actions for case {entry.id}"
              onchange={(event) => {
                const select = event.currentTarget;
                runAction(select.value, entry);
                select.value = "";
              }}
            >
              <option value="">Actions</option>
              <option value="view">View details</option>
              <option value="copy-case">Copy case ID</option>
              <option value="copy-user">Copy user ID</option>
              {#if entry.targetId}
                <option value="copy-target">Copy target ID</option>
              {/if}
            </select>
          </td>
        </tr>
      {/each}
    </Table>
  {/if}

  <div class="pagination">
    <span>{data.total} total</span>
    <span class="actions">
      {#if data.page > 1}
        <Button
          variant="secondary"
          size="sm"
          href={pageHref(data.page - 1)}
          label="Previous page"
        >
          Previous
        </Button>
      {/if}
      {#if data.page < data.totalPages}
        <Button
          variant="secondary"
          size="sm"
          href={pageHref(data.page + 1)}
          label="Next page"
        >
          Next
        </Button>
      {/if}
    </span>
  </div>
</Panel>

<style>
  .detail-list {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-1) var(--space-4);
    margin: 0;
  }

  .detail-list dt {
    color: var(--color-muted);
    font-weight: var(--weight-medium);
  }

  .detail-list dd {
    margin: 0;
    min-width: 0;
  }

  .detail-list pre {
    max-height: 320px;
  }
</style>
