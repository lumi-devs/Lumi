<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** Visual weight. `primary` is the single main action on a surface. */
    variant?: "primary" | "secondary" | "ghost" | "danger";
    /** `sm` is for dense rows; it still reaches 44px on touch pointers. */
    size?: "md" | "sm";
    /** Submit buttons inside a form. */
    type?: "button" | "submit" | "reset";
    /** Renders an anchor styled as a button. */
    href?: string;
    /** Blocks input and shows a pending label. */
    loading?: boolean;
    disabled?: boolean;
    /** Required when the button has no visible text. */
    label?: string;
    title?: string;
    onclick?: (event: MouseEvent) => void;
    children: Snippet;
  }

  let {
    variant = "primary",
    size = "md",
    type = "button",
    href,
    loading = false,
    disabled = false,
    label,
    title,
    onclick,
    children,
  }: Props = $props();

  const styles = $derived(
    `btn ${variant} ${size === "sm" ? "sm" : ""} ${loading ? "loading" : ""}`,
  );
</script>

{#if href}
  <a class={styles} {href} aria-label={label} {title} aria-disabled={disabled}>
    {@render children()}
    {#if loading}<span class="spinner" aria-hidden="true"></span>{/if}
  </a>
{:else}
  <button
    class={styles}
    {type}
    disabled={disabled || loading}
    {title}
    aria-label={label}
    aria-busy={loading}
    {onclick}
  >
    {@render children()}
    {#if loading}
      <span class="spinner" aria-hidden="true"></span>
      <span class="sr-only">Working</span>
    {/if}
  </button>
{/if}

<style>
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    min-height: var(--tap);
    padding: var(--space-2) var(--space-4);
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    line-height: var(--leading-tight);
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    cursor: pointer;
    text-decoration: none;
    white-space: nowrap;
    transition:
      background-color var(--motion-fast) var(--ease),
      border-color var(--motion-fast) var(--ease),
      color var(--motion-fast) var(--ease);
  }

  .sm {
    min-height: 36px;
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-xs);
  }

  .primary {
    background: var(--color-accent);
    color: var(--color-on-accent);
  }

  .primary:hover {
    background: color-mix(in srgb, var(--color-accent) 90%, var(--color-ink));
  }

  .secondary {
    background: transparent;
    color: var(--color-ink);
    border-color: var(--color-line);
  }

  .secondary:hover {
    background: var(--color-surface-alt);
    border-color: var(--color-muted);
  }

  .ghost {
    background: transparent;
    color: var(--color-accent);
  }

  .ghost:hover {
    background: color-mix(in srgb, var(--color-accent) 10%, transparent);
  }

  .danger {
    background: var(--color-danger);
    color: var(--color-on-danger);
  }

  .danger:hover {
    background: color-mix(in srgb, var(--color-danger) 90%, var(--color-ink));
  }

  .btn:disabled,
  .btn[aria-disabled="true"] {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .spinner {
    width: var(--space-3);
    height: var(--space-3);
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: spin 700ms linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (pointer: coarse) {
    .sm {
      min-height: var(--tap);
    }
  }
</style>
