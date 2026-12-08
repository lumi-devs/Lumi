<script lang="ts">
  import { page } from "$app/state";
  import Button from "#lib/components/ui/Button.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";

  const title = $derived(
    page.status === 403
      ? "You need Manage Server"
      : page.status === 404
        ? "Page not found"
        : "This page did not load",
  );

  const detail = $derived(
    page.status === 403
      ? "Only members with Manage Server on this server can open this page."
      : page.status === 404
        ? "The address does not match a dashboard page. It may have moved."
        : "Try again. If it keeps failing, return to the server list and reopen the server.",
  );
</script>

<svelte:head>
  <title>{title} · Lumi dashboard</title>
</svelte:head>

<div class="login-wrap">
  <Panel>
    <p class="hint">Error {page.status}</p>
    <h1>{title}</h1>
    <p class="muted">{detail}</p>
    {#if page.status !== 403 && page.error?.message}
      <p class="hint">{page.error.message}</p>
    {/if}
    <div class="actions">
      <Button href="/guilds">Back to servers</Button>
      <Button variant="secondary" href="/">Home</Button>
    </div>
  </Panel>
</div>
