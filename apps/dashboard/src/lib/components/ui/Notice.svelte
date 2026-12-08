<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    tone?: "info" | "success" | "warn" | "error";
    /** `assert` = role="alert" for failures, `status` = polite live region, `off` = static. */
    live?: "off" | "status" | "assert";
    title?: string;
    children: Snippet;
  }

  let { tone = "info", live = "off", title, children }: Props = $props();

  const role = $derived(
    live === "assert" ? "alert" : live === "status" ? "status" : undefined,
  );
  const politeness = $derived(
    live === "assert" ? "assertive" : live === "status" ? "polite" : undefined,
  );
</script>

<div class="notice {tone}" {role} aria-live={politeness}>
  {#if title}<strong>{title}</strong>{/if}
  {@render children()}
</div>

<style>
  .notice {
    border: 1px solid
      color-mix(in srgb, var(--color-accent) 30%, var(--color-line));
    background: color-mix(
      in srgb,
      var(--color-accent) 7%,
      var(--color-surface)
    );
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-md);
    margin-bottom: var(--space-4);
    font-size: var(--text-sm);
  }

  .notice strong {
    display: block;
    margin-bottom: var(--space-1);
    font-size: var(--text-sm);
  }

  .success {
    border-color: color-mix(in srgb, var(--color-ok) 30%, var(--color-line));
    background: color-mix(in srgb, var(--color-ok) 7%, var(--color-surface));
  }

  .success strong {
    color: var(--color-ok);
  }

  .warn {
    border-color: color-mix(in srgb, var(--color-warn) 30%, var(--color-line));
    background: color-mix(in srgb, var(--color-warn) 7%, var(--color-surface));
  }

  .warn strong {
    color: var(--color-warn);
  }

  .error {
    border-color: color-mix(
      in srgb,
      var(--color-danger) 30%,
      var(--color-line)
    );
    background: var(--color-danger-soft);
  }

  .error strong {
    color: var(--color-danger);
  }
</style>
