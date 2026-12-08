<script lang="ts">
  import Notice from "./Notice.svelte";

  interface Props {
    /** The SvelteKit action result, or null. */
    form:
      | {
          success?: string | boolean;
          warning?: string;
          error?: string;
        }
      | null
      | undefined;
  }

  let { form }: Props = $props();
</script>

{#if form?.success}
  <Notice tone="success" live="status">
    {typeof form.success === "string" ? form.success : "Saved."}
  </Notice>
{/if}
{#if form?.warning}
  <Notice tone="warn" live="status">{form.warning}</Notice>
{/if}
{#if form?.error}
  <Notice tone="error" live="assert">{form.error}</Notice>
{/if}
