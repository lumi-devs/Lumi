<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** Visible label. Required for every input. */
    label: string;
    /** Must match the id of the wrapped input. */
    for?: string;
    hint?: string;
    /** Field-level failure, announced with role="alert". */
    error?: string;
    required?: boolean;
    /** Spans the full form row. */
    full?: boolean;
    /** Checkbox/radio layout: the label wraps the control. */
    check?: boolean;
    children: Snippet;
  }

  let {
    label,
    for: id,
    hint,
    error,
    required = false,
    full = false,
    check = false,
    children,
  }: Props = $props();
</script>

<div class="field" class:full>
  {#if check}
    <label class="check">
      {@render children()}
      <span>
        {label}{#if required}<span aria-hidden="true"> *</span>{/if}
      </span>
    </label>
  {:else}
    {#if id}
      <label for={id}>
        {label}{#if required}<span aria-hidden="true"> *</span>{/if}
      </label>
    {:else}
      <span class="label">
        {label}{#if required}<span aria-hidden="true"> *</span>{/if}
      </span>
    {/if}
    {@render children()}
  {/if}
  {#if hint}<span class="hint">{hint}</span>{/if}
  {#if error}<span class="error" role="alert">{error}</span>{/if}
</div>

<style>
  .field {
    display: grid;
    gap: var(--space-1);
    align-content: start;
  }

  .full {
    grid-column: 1 / -1;
  }

  .field > label,
  .field > .label {
    color: var(--color-muted);
    font-weight: var(--weight-normal);
    letter-spacing: 0.01em;
    font-size: var(--text-sm);
  }

  .check {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--tap);
    color: var(--color-ink);
    cursor: pointer;
  }

  .error {
    color: var(--color-danger);
    font-size: var(--text-sm);
  }
</style>
