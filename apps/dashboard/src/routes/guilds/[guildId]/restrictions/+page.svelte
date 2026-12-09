<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import { SnowflakePatternSource } from "#lib/snowflake.js";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data } = $props();

  const configured = $derived(data.configured);
</script>

<svelte:head>
  <title>Restrictions · Lumi dashboard</title>
</svelte:head>

<h2>Restrictions</h2>
<p class="muted">
  Active deny-by-default restriction roles. The bot removes roles and closes the
  matching case when a restriction expires.
</p>

{#if data.error}
  <Notice tone="error" live="status" title="Restrictions unavailable">
    {data.error}
  </Notice>
{/if}

<Panel>
  <h3>Filter</h3>
  <form method="GET" class="form-grid">
    <Field
      label="Member ID"
      for="restriction-user"
      hint="Leave empty to list active restrictions across this server."
    >
      <input
        id="restriction-user"
        name="userId"
        type="text"
        inputmode="numeric"
        pattern={SnowflakePatternSource}
        value={data.filterUserId}
        placeholder="123456789012345678"
      />
    </Field>
    <div class="actions">
      <Button type="submit" variant="secondary">Apply filter</Button>
      <Button href="/guilds/{data.guild.id}/restrictions" variant="ghost">
        Reset
      </Button>
    </div>
  </form>
</Panel>

<Panel>
  <h3>Active restrictions</h3>
  {#if data.rows.length === 0}
    <EmptyState
      title="No active restrictions"
      description={data.filterUserId
        ? "This member has no active restriction roles."
        : "No member currently holds a restriction role."}
    />
  {:else}
    <Table
      caption="Active restriction roles in this server"
      headers={[
        "Member",
        "Type",
        "Case",
        "Expires",
        "Applied",
        "Moderator",
        "Roles",
        "Reason",
      ]}
    >
      {#each data.rows as row (`${row.userId}-${row.type}`)}
        <tr>
          <td><code>{row.userId}</code></td>
          <td>{row.type}</td>
          <td>
            {#if row.caseNumber !== null}
              <a href="/guilds/{data.guild.id}/cases/{row.caseNumber}">
                #{row.caseNumber}
              </a>
            {:else}
              —
            {/if}
          </td>
          <td>{formatDate(row.expiresAt)}</td>
          <td>{formatDate(row.appliedAt)}</td>
          <td><code>{row.moderatorId}</code></td>
          <td>
            {#each row.roleIds as roleId (roleId)}
              <code>{roleId}</code>
            {/each}
          </td>
          <td>{row.reason}</td>
        </tr>
      {/each}
    </Table>
    {#if data.nextHref}
      <div class="pagination">
        <Button href={data.nextHref} variant="secondary" size="sm">
          Next page
        </Button>
      </div>
    {/if}
  {/if}
</Panel>

<Panel>
  <h3>Configured roles</h3>
  {#if configured.length === 0}
    <p class="muted">Restriction roles are unavailable.</p>
  {:else}
    <Table
      caption="Restriction role configuration per type"
      headers={["Type", "Description", "Role IDs"]}
    >
      {#each configured as entry (entry.type)}
        <tr>
          <td>{entry.label}</td>
          <td>{entry.description}</td>
          <td>
            {#if entry.roleIds.length === 0}
              <span class="muted">Not configured</span>
            {:else}
              {#each entry.roleIds as roleId (roleId)}
                <code>{roleId}</code>
              {/each}
            {/if}
          </td>
        </tr>
      {/each}
    </Table>
  {/if}
</Panel>
