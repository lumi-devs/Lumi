<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data } = $props();
</script>

<h2>Stats</h2>
<p class="muted">
  Read-only server statistics from the bot's snapshots. Nothing here changes
  your server.
</p>

{#if data.latest}
  <div class="stats">
    <div class="stat">
      <strong>{data.latest.memberCount}</strong>
      <span>Members</span>
    </div>
    <div class="stat">
      <strong>{data.latest.onlineCount}</strong>
      <span>Online</span>
    </div>
    <div class="stat">
      <strong>{data.latest.voiceCount}</strong>
      <span>In voice</span>
    </div>
    <div class="stat">
      <strong>{data.latest.channelCount}/{data.latest.roleCount}</strong>
      <span>Channels / roles</span>
    </div>
    <div class="stat">
      <strong>{data.messages7d}</strong>
      <span>Messages (7 days)</span>
    </div>
    <div class="stat">
      <strong>{data.voiceMinutes7d}</strong>
      <span>Voice minutes (7 days)</span>
    </div>
    <div class="stat">
      <strong>{data.economy.users}</strong>
      <span>Economy accounts</span>
    </div>
    <div class="stat">
      <strong>{data.levelingUsers}</strong>
      <span>Leveling profiles</span>
    </div>
  </div>
  <p class="hint">
    Latest snapshot: {formatDate(data.latest.capturedAt)} · boosts:
    {data.latest.boostCount} (tier {data.latest.boostTier})
  </p>
{:else}
  <Panel>
    <EmptyState
      title="No stats snapshot yet"
      description="The bot records a snapshot within its first hour in the server. Reload this page later."
    />
  </Panel>
{/if}

<Panel>
  <h3>Snapshot history</h3>
  {#if data.snapshots.length === 0}
    <EmptyState
      title="No snapshots recorded"
      description="Snapshots appear here as the bot collects them."
    />
  {:else}
    <Table
      caption="Snapshot history"
      headers={[
        "Captured",
        "Members",
        "Online",
        "Voice",
        "Channels",
        "Roles",
        "Boosts",
      ]}
    >
      {#each data.snapshots as snapshot (snapshot.id)}
        <tr>
          <td>{formatDate(snapshot.capturedAt)}</td>
          <td>{snapshot.memberCount}</td>
          <td>{snapshot.onlineCount}</td>
          <td>{snapshot.voiceCount}</td>
          <td>{snapshot.channelCount}</td>
          <td>{snapshot.roleCount}</td>
          <td>{snapshot.boostCount}</td>
        </tr>
      {/each}
    </Table>
  {/if}
</Panel>

<Panel>
  <h3>Events (last 7 days)</h3>
  {#if data.events.length === 0}
    <EmptyState
      title="No events this week"
      description="Events are counted when members join, leave, message or join voice."
    />
  {:else}
    <Table caption="Events in the last 7 days" headers={["Event", "Count"]}>
      {#each data.events as event (event.type)}
        <tr><td><code>{event.type}</code></td><td>{event.count}</td></tr>
      {/each}
    </Table>
  {/if}
</Panel>

<Panel>
  <h3>Economy totals</h3>
  <div class="grid">
    <div class="stat">
      <strong>{data.economy.balance}</strong>
      <span>Wallet balance</span>
    </div>
    <div class="stat">
      <strong>{data.economy.bank}</strong>
      <span>Bank balance</span>
    </div>
  </div>
</Panel>
