<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import { SnowflakePatternSource } from "#lib/snowflake.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";
  import { CaseTypeChoices } from "#lib/moderation.js";

  let { data } = $props();

  const filters = $derived(data.filters);

  function stateTone(row: {
    active: boolean;
    archived: boolean;
  }): "ok" | "warn" | "neutral" {
    if (row.archived) return "warn";
    return row.active ? "ok" : "neutral";
  }

  function stateText(row: { active: boolean; archived: boolean }): string {
    const state = row.active ? "active" : "closed";
    return row.archived ? `archived · ${state}` : state;
  }
</script>

<svelte:head>
  <title>Cases · Lumi dashboard</title>
</svelte:head>

<h2>Cases</h2>
<p class="muted">
  Every moderation case the bot recorded for this server. Archived cases stay
  searchable but are hidden from default lists in Discord.
</p>

{#if data.error}
  <Notice tone="error" live="status" title="Cases unavailable">
    {data.error}
  </Notice>
{/if}

<Panel>
  <h3>Filters</h3>
  <form method="GET" class="form-grid">
    <Field label="Target member ID" for="case-target">
      <input
        id="case-target"
        name="targetId"
        type="text"
        inputmode="numeric"
        pattern={SnowflakePatternSource}
        value={filters.targetId}
        placeholder="123456789012345678"
      />
    </Field>
    <Field label="Moderator member ID" for="case-moderator">
      <input
        id="case-moderator"
        name="moderatorId"
        type="text"
        inputmode="numeric"
        pattern={SnowflakePatternSource}
        value={filters.moderatorId}
        placeholder="123456789012345678"
      />
    </Field>
    <Field label="Case type" for="case-type">
      <select id="case-type" name="type">
        <option value="">Any type</option>
        {#each CaseTypeChoices as type (type)}
          <option value={type} selected={filters.type === type}>{type}</option>
        {/each}
      </select>
    </Field>
    <Field label="State" for="case-active">
      <select id="case-active" name="active">
        <option value="all" selected={filters.active === "all"}>
          Active and closed
        </option>
        <option value="active" selected={filters.active === "active"}>
          Active
        </option>
        <option value="closed" selected={filters.active === "closed"}>
          Closed
        </option>
      </select>
    </Field>
    <Field label="Archived cases" for="case-archived">
      <select id="case-archived" name="archived">
        <option value="exclude" selected={filters.archived === "exclude"}>
          Hide archived
        </option>
        <option value="include" selected={filters.archived === "include"}>
          Include archived
        </option>
        <option value="only" selected={filters.archived === "only"}>
          Only archived
        </option>
      </select>
    </Field>
    <Field label="From" for="case-from" hint="YYYY-MM-DD or ISO timestamp.">
      <input id="case-from" name="from" type="text" value={filters.from} />
    </Field>
    <Field label="To" for="case-to" hint="YYYY-MM-DD or ISO timestamp.">
      <input id="case-to" name="to" type="text" value={filters.to} />
    </Field>
    <div class="actions">
      <Button type="submit" variant="secondary">Apply filters</Button>
      <Button href="/guilds/{data.guild.id}/cases" variant="ghost">
        Reset
      </Button>
    </div>
  </form>
</Panel>

<Panel>
  <h3>{data.total} case{data.total === 1 ? "" : "s"}</h3>
  {#if data.rows.length === 0}
    <EmptyState
      title="No cases match these filters"
      description="Clear the filters, or wait for the bot to record a moderation action."
    >
      <Button variant="secondary" href="/guilds/{data.guild.id}/cases">
        Clear filters
      </Button>
    </EmptyState>
  {:else}
    <Table
      caption="Moderation cases for this server"
      headers={["Case", "Type", "Target", "Moderator", "State", "Created", ""]}
    >
      {#each data.rows as row (row.id)}
        <tr>
          <td>#{row.caseNumber}</td>
          <td>{row.typeLabel}</td>
          <td><code>{row.targetId}</code></td>
          <td><code>{row.moderatorId}</code></td>
          <td><Badge tone={stateTone(row)} text={stateText(row)} /></td>
          <td>{formatDate(row.createdAt)}</td>
          <td class="actions">
            <Button
              href="/guilds/{data.guild.id}/cases/{row.caseNumber}"
              variant="secondary"
              size="sm"
            >
              Open
            </Button>
          </td>
        </tr>
      {/each}
    </Table>
    <div class="pagination">
      <span>{data.total} total</span>
      <span class="actions">
        {#if data.newerHref}
          <Button href={data.newerHref} variant="secondary" size="sm">
            Newer
          </Button>
        {/if}
        {#if data.olderHref}
          <Button href={data.olderHref} variant="secondary" size="sm">
            Older
          </Button>
        {/if}
      </span>
    </div>
  {/if}
</Panel>
