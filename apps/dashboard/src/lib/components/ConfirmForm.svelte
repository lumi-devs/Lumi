<script lang="ts">
  import { tick } from "svelte";
  import { enhance } from "$app/forms";
  import Button from "./ui/Button.svelte";

  interface HiddenField {
    name: string;
    value: string | number;
  }

  interface Props {
    action: string;
    csrfToken: string;
    buttonLabel: string;
    message: string;
    confirmLabel?: string;
    hidden?: HiddenField[];
    small?: boolean;
  }

  let {
    action,
    csrfToken,
    buttonLabel,
    message,
    confirmLabel = "Confirm delete",
    hidden = [],
    small = false,
  }: Props = $props();

  let confirming = $state(false);
  let pending = $state(false);
  let triggerHost = $state<HTMLSpanElement>();
  let confirmHost = $state<HTMLSpanElement>();

  function focusFirst(host: HTMLSpanElement | undefined): void {
    host?.querySelector<HTMLElement>("button, a")?.focus();
  }

  function begin(): void {
    confirming = true;
    void tick().then(() => focusFirst(confirmHost));
  }

  function cancel(): void {
    confirming = false;
    void tick().then(() => focusFirst(triggerHost));
  }
</script>

{#if !confirming}
  <span class="host" bind:this={triggerHost}>
    <Button variant="danger" size={small ? "sm" : "md"} onclick={begin}>
      {buttonLabel}
    </Button>
  </span>
{:else}
  <form
    method="POST"
    {action}
    class="confirm-form"
    use:enhance={() => {
      pending = true;
      return async ({ update }) => {
        pending = false;
        await update();
      };
    }}
  >
    <input type="hidden" name="_csrf" value={csrfToken} />
    {#each hidden as field (field.name)}
      <input type="hidden" name={field.name} value={field.value} />
    {/each}
    <span class="confirm-message" role="alert">{message}</span>
    <span class="confirm-actions" bind:this={confirmHost}>
      <Button
        variant="danger"
        size={small ? "sm" : "md"}
        type="submit"
        loading={pending}
      >
        {confirmLabel}
      </Button>
      <Button variant="secondary" size={small ? "sm" : "md"} onclick={cancel}>
        Cancel
      </Button>
    </span>
  </form>
{/if}

<style>
  .host {
    display: inline-flex;
  }

  .confirm-form {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border: 1px solid var(--color-danger);
    border-radius: var(--radius-md);
    background: var(--color-danger-soft);
  }

  .confirm-message {
    font-size: var(--text-sm);
    color: var(--color-ink);
  }

  .confirm-actions {
    display: inline-flex;
    gap: var(--space-2);
    margin-left: auto;
  }
</style>
