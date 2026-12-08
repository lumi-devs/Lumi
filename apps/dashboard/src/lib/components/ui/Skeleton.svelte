<script lang="ts">
  interface Props {
    /** Number of placeholder rows. */
    rows?: number;
    /** Announced to assistive technology while the region loads. */
    label?: string;
  }

  let { rows = 3, label = "Loading" }: Props = $props();

  const widths = [100, 72, 88];
</script>

<div class="skeleton" role="status" aria-live="polite">
  <span class="sr-only">{label}</span>
  {#each Array(rows) as _, index (index)}
    <span class="bar" style="width: {widths[index % widths.length]}%"></span>
  {/each}
</div>

<style>
  .skeleton {
    display: grid;
    gap: var(--space-2);
  }

  .bar {
    display: block;
    height: var(--space-4);
    border-radius: var(--radius-sm);
    background: var(--color-surface-alt);
    animation: skeleton-pulse var(--motion-base) var(--ease) infinite alternate;
  }

  @keyframes skeleton-pulse {
    from {
      opacity: 0.45;
    }

    to {
      opacity: 1;
    }
  }
</style>
