<script lang="ts">
  import Button from "#lib/components/ui/Button.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";

  let { data } = $props();
</script>

<svelte:head>
  <title>Lumi dashboard</title>
</svelte:head>

<div class="login-wrap">
  <Panel>
    <h1>Manage your Discord server</h1>
    <p class="muted">
      Configure modules, permits, security and tickets. You need Manage Server
      on the server you want to open.
    </p>
    {#if data.error}
      <Notice tone="error" live="assert">{data.error}</Notice>
    {/if}
    <p>
      <Button href="/auth/login">Sign in with Discord</Button>
    </p>
    <p class="hint">
      Sessions are short-lived and stored server-side. Your Discord token never
      reaches this browser.
    </p>
  </Panel>
</div>
