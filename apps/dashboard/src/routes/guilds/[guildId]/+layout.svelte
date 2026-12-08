<script lang="ts">
  import { page } from "$app/state";
  import { formatDate } from "#lib/format.js";
  import Notice from "#lib/components/ui/Notice.svelte";

  let { data, children } = $props();

  const links = [
    { href: "", label: "Overview" },
    { href: "/modules", label: "Modules" },
    { href: "/music", label: "Music" },
    { href: "/permits", label: "Permits" },
    { href: "/settings", label: "Server settings" },
    { href: "/cases", label: "Cases & audit" },
    { href: "/security", label: "Security" },
    { href: "/features", label: "Features" },
    { href: "/stats", label: "Stats" },
    { href: "/addons", label: "Add-ons" },
  ];

  const base = $derived(`/guilds/${data.guild.id}`);
  const currentPath = $derived(page.url.pathname);

  function isActive(href: string): boolean {
    const target = `${base}${href}`;
    if (href === "") return currentPath === base || currentPath === `${base}/`;
    return currentPath === target || currentPath.startsWith(`${target}/`);
  }
</script>

<svelte:head>
  <title>{data.guild.name} · Lumi dashboard</title>
</svelte:head>

<div class="page-hero">
  <a href="/guilds" class="guild-icon" aria-label="Back to server list">
    {#if data.guild.iconUrl}
      <img
        src={data.guild.iconUrl}
        alt=""
        width="56"
        height="56"
        class="guild-image"
      />
    {:else}
      {data.guild.name.slice(0, 2).toUpperCase()}
    {/if}
  </a>
  <div>
    <h1>{data.guild.name}</h1>
    <p class="muted">
      {data.guild.owner ? "Server owner" : "Manage Server"}
    </p>
  </div>
</div>

{#if !data.guild.known}
  <Notice tone="warn" live="status" title="Lumi is not in this server">
    Changes made here are saved, but commands, moderation and music cannot run
    until Lumi is added to the server.
  </Notice>
{:else if data.guild.leftAt}
  <Notice tone="warn" live="status" title="Lumi left this server">
    Lumi left on {formatDate(data.guild.leftAt)}. Settings stay saved; add Lumi
    again to run commands.
  </Notice>
{/if}

<div class="shell">
  <details class="sidebar" open>
    <summary>Server sections</summary>
    <nav aria-label="Server sections">
      {#each links as link (link.href)}
        <a
          href="{base}{link.href}"
          aria-current={isActive(link.href) ? "page" : undefined}
        >
          {link.label}
        </a>
      {/each}
    </nav>
  </details>

  <section class="content">
    {@render children()}
  </section>
</div>
