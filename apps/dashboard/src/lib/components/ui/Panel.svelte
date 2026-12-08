<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** Renders a clickable tile, used where the whole surface is a link. */
    href?: string;
    ariaLabel?: string;
    children: Snippet;
  }

  let { href, ariaLabel, children }: Props = $props();

  const styles = $derived(`panel ${href ? "link" : ""}`);
</script>

{#if href}
  <a class={styles} {href} aria-label={ariaLabel}>
    {@render children()}
  </a>
{:else}
  <section class={styles} aria-label={ariaLabel}>
    {@render children()}
  </section>
{/if}

<style>
  .panel {
    display: block;
    background: var(--color-surface);
    border: 1px solid var(--color-line);
    border-radius: var(--radius-lg);
    padding: var(--space-5);
    margin-bottom: var(--space-5);
  }

  .link {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    color: inherit;
    text-decoration: none;
    padding: var(--space-4);
    margin-bottom: 0;
    transition: border-color var(--motion-fast) var(--ease);
  }

  .link:hover {
    border-color: var(--color-accent);
  }

  @media (min-width: 900px) {
    .panel {
      padding: var(--space-6);
    }

    .link {
      padding: var(--space-4);
    }
  }
</style>
