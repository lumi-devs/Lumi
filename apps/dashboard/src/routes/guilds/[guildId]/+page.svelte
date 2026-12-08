<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data } = $props();
</script>

{#if !data.modules}
  <Notice tone="warn" live="status" title="Live module state unavailable">
    The dashboard cannot reach the bot right now. Module counts and toggles stay
    read-only until it reconnects.
  </Notice>
{/if}

<div class="stats">
  <div class="stat">
    <strong>
      {data.modules ? `${data.modules.enabled}/${data.modules.available}` : "—"}
    </strong>
    <span>Modules enabled</span>
  </div>
  <div class="stat">
    <strong>{data.permitCount}</strong>
    <span>Permits configured</span>
  </div>
  <div class="stat">
    <strong>{data.openTickets}</strong>
    <span>Open tickets</span>
  </div>
  <div class="stat">
    <strong>{data.memberCount ?? "—"}</strong>
    <span>
      Members
      {data.snapshotAt
        ? `(last snapshot, ${formatDate(data.snapshotAt)})`
        : "(no snapshot yet)"}
    </span>
  </div>
</div>

<Panel>
  <h2>Quick actions</h2>
  <div class="actions">
    <Button href="/guilds/{data.guild.id}/modules">Open modules</Button>
    <Button href="/guilds/{data.guild.id}/permits" variant="secondary">
      Open permits
    </Button>
    <Button href="/guilds/{data.guild.id}/security" variant="secondary">
      Open security
    </Button>
    <Button href="/guilds/{data.guild.id}/features" variant="secondary">
      Open features
    </Button>
  </div>
</Panel>

<Panel>
  <h2>Recent audit activity</h2>
  {#if data.recentAudit.length === 0}
    <EmptyState
      title="No audit entries yet"
      description="Moderation actions and dashboard changes appear here once they happen."
    />
  {:else}
    <Table
      caption="Recent audit activity"
      headers={["Action", "User", "Target", "When"]}
    >
      {#each data.recentAudit as entry (entry.id)}
        <tr>
          <td><code>{entry.action}</code></td>
          <td>
            {#if entry.userName}
              <a
                href="https://discord.com/users/{entry.userId}"
                target="_blank"
                rel="noreferrer"
              >
                {entry.userName}
              </a>
            {:else}
              <code>{entry.userId}</code>
            {/if}
          </td>
          <td>{entry.targetId ?? "—"}</td>
          <td>{formatDate(entry.createdAt)}</td>
        </tr>
      {/each}
    </Table>
  {/if}
  <p>
    <a href="/guilds/{data.guild.id}/cases">View all cases and audit logs</a>
  </p>
</Panel>

<Panel>
  <h2>Backups</h2>
  {#if data.latestBackup}
    <p>
      Latest backup <code>{data.latestBackup.id}</code>
      ({data.latestBackup.reason}) created {formatDate(
        data.latestBackup.createdAt,
      )}.
    </p>
    <Button href="/guilds/{data.guild.id}/security" variant="secondary">
      Open security controls
    </Button>
  {:else}
    <EmptyState
      title="No backups yet"
      description="Enable scheduled backups on the Security page to keep a copy of roles and channels."
    >
      <Button href="/guilds/{data.guild.id}/security" variant="secondary">
        Open security
      </Button>
    </EmptyState>
  {/if}
</Panel>
