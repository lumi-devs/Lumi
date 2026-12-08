<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** Short title naming what is not here. */
    title: string;
    /** One sentence: why it is empty and what to do next. */
    description?: string;
    children?: Snippet;
  }

  let { title, description, children }: Props = $props();
</script>

<div class="empty">
  <p class="title">{title}</p>
  {#if description}<p class="description">{description}</p>{/if}
  {#if children}<div class="action">{@render children()}</div>{/if}
</div>

<style>
  .empty {
    background: color-mix(in srgb, var(--color-surface-alt) 55%, transparent);
    border-radius: var(--radius-lg);
    padding: var(--space-6) var(--space-5);
    text-align: center;
  }

  .title {
    margin: 0 0 var(--space-1);
    color: var(--color-ink);
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
  }

  .description {
    margin: 0 auto;
    max-width: 42ch;
    color: var(--color-muted);
    font-size: var(--text-sm);
  }

  .action {
    margin-top: var(--space-4);
    display: flex;
    justify-content: center;
  }
</style>
