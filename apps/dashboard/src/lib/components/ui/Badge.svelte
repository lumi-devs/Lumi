<script lang="ts">
  interface Props {
    /** Status tone. The text is required so status is never carried by colour alone. */
    tone?: "neutral" | "ok" | "warn" | "danger";
    text: string;
  }

  let { tone = "neutral", text }: Props = $props();
</script>

<span class="badge {tone}">{text}</span>

<style>
  .badge {
    display: inline-block;
    font-size: var(--text-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    border-radius: var(--radius-pill);
    padding: 0 var(--space-2);
    background: var(--color-surface-alt);
    color: var(--color-muted);
    line-height: 1.5;
    white-space: nowrap;
    vertical-align: middle;
  }

  .ok {
    color: var(--color-ok);
    background: color-mix(in srgb, var(--color-ok) 14%, transparent);
  }

  .warn {
    color: var(--color-warn);
    background: color-mix(in srgb, var(--color-warn) 14%, transparent);
  }

  .danger {
    color: var(--color-danger);
    background: color-mix(in srgb, var(--color-danger) 14%, transparent);
  }
</style>
