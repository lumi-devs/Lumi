<script lang="ts">
  import "../app.css";
  import { navigating } from "$app/state";
  import Button from "#lib/components/ui/Button.svelte";

  let { data, children } = $props();

  const loading = $derived(Boolean(navigating.to));
</script>

<a class="skip-link" href="#main">Skip to content</a>

<header class="topbar">
  <div class="topbar-inner">
    <a class="brand" href="/">
      <span class="brand-mark" aria-hidden="true">L</span>
      <span>Lumi dashboard</span>
    </a>
    <span class="topbar-spacer"></span>
    {#if data.user}
      <span class="user-chip">
        {#if data.user.avatarUrl}
          <img
            class="avatar"
            src={data.user.avatarUrl}
            alt=""
            width="28"
            height="28"
          />
        {/if}
        <span>{data.user.displayName ?? data.user.username}</span>
      </span>
      <form method="POST" action="/auth/logout">
        <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
        <Button variant="secondary" size="sm" type="submit">Sign out</Button>
      </form>
    {:else}
      <Button href="/auth/login" size="sm">Sign in with Discord</Button>
    {/if}
  </div>
  {#if loading}
    <div class="route-loading" role="status" aria-live="polite">
      <span class="sr-only">Loading page</span>
    </div>
  {/if}
</header>

<main id="main">
  {@render children()}
</main>
