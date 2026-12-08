<script lang="ts">
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";

  let { data } = $props();
</script>

<svelte:head>
  <title>Your servers · Lumi dashboard</title>
</svelte:head>

<div class="page-hero">
  <div>
    <h1>Your servers</h1>
    <p class="muted">
      Servers where you have Manage Server. Lumi must be a member before
      commands and moderation run.
    </p>
  </div>
</div>

{#if data.guilds.length === 0}
  <Panel>
    <EmptyState
      title="No servers found"
      description="Your Discord account has no server where you have Manage Server, or the sign-in did not include your server list."
    >
      <Button href="/auth/login" variant="secondary">Sign in again</Button>
    </EmptyState>
  </Panel>
{:else}
  <div class="grid">
    {#each data.guilds as guild (guild.id)}
      <Panel href="/guilds/{guild.id}" ariaLabel="Open {guild.name}">
        {#if guild.iconUrl}
          <img
            class="guild-icon"
            src={guild.iconUrl}
            alt=""
            width="44"
            height="44"
          />
        {:else}
          <span class="guild-icon" aria-hidden="true">
            {guild.name.slice(0, 2).toUpperCase()}
          </span>
        {/if}
        <span class="guild-meta">
          <strong>{guild.name}</strong>
          <span class="muted">{guild.owner ? "Owner" : "Manage Server"}</span>
        </span>
      </Panel>
    {/each}
  </div>
{/if}

<style>
  .guild-meta {
    display: grid;
    gap: var(--space-1);
    min-width: 0;
  }

  .guild-meta strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
