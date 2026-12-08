<script lang="ts">
  import { enhance } from "$app/forms";

  let { data, form } = $props();

  const StateCopy: Record<
    string,
    { title: string; body: string; tone: "ok" | "warn" | "error" | "info" }
  > = {
    used: {
      title: "This link was already used",
      body: "Verification links work once. If you still cannot see the server, ask staff for a new prompt.",
      tone: "warn",
    },
    expired: {
      title: "This link expired",
      body: "Verification links have a short lifetime. Ask staff to send you a fresh one.",
      tone: "warn",
    },
    invalid: {
      title: "This link is not valid",
      body: "Check that you copied the whole link from the message the bot sent you.",
      tone: "error",
    },
    misconfigured: {
      title: "Verification is not ready",
      body: "The server's verified role is missing. Ask staff to fix it in the Verification module settings.",
      tone: "error",
    },
    disabled: {
      title: "Web verification is off",
      body: "This server does not accept browser verification right now. Ask staff to verify you in Discord.",
      tone: "warn",
    },
  };

  const state = $derived(data.renderer?.state ?? "invalid");
  const copy = $derived(StateCopy[state]);
</script>

<svelte:head>
  <title>Verify · Lumi</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="verify-shell">
  <section class="verify-card">
    {#if data.renderer?.guild}
      <header class="verify-head">
        {#if data.renderer.guild.icon}
          <img
            class="verify-icon"
            src={data.renderer.guild.icon}
            alt=""
            width="48"
            height="48"
          />
        {/if}
        <div>
          <h1>{data.renderer.guild.name}</h1>
          <p class="muted">Member verification</p>
        </div>
      </header>
    {:else}
      <h1>Lumi verification</h1>
    {/if}

    {#if form?.success}
      <p class="verify-status" data-tone="ok">{form.success}</p>
      {#if data.renderer?.roles}
        {#if form.verifiedRoleId === data.renderer.roles.verifiedId}
          <p class="muted">
            You now have the <strong>{data.renderer.roles.verifiedName}</strong> role.
          </p>
        {/if}
      {/if}
      <p class="muted">You can close this tab and return to Discord.</p>
    {:else if data.rpcError}
      <p class="verify-status" data-tone="error">Verification is unavailable</p>
      <p>The bot did not answer. Try again in a moment.</p>
    {:else if state === "ready" && data.renderer?.captcha}
      {#if data.renderer.user}
        <p class="muted">
          Verifying <strong>{data.renderer.user.username}</strong>
        </p>
      {/if}
      <p>
        Answer the question below to receive the
        <strong>{data.renderer.roles?.verifiedName ?? "verified"}</strong> role.
      </p>
      <form method="POST" use:enhance>
        <input type="hidden" name="nonce" value={data.renderer.captcha.nonce} />
        <label for="answer">{data.renderer.captcha.question}</label>
        <input
          id="answer"
          name="answer"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          maxlength="16"
          required
        />
        {#if form?.error}
          <p class="verify-status" data-tone="error">{form.error}</p>
        {/if}
        <button type="submit">Verify</button>
      </form>
      {#if data.renderer.roles?.pendingName}
        <p class="muted">
          You keep the <strong>{data.renderer.roles.pendingName}</strong> role until
          this succeeds.
        </p>
      {/if}
    {:else if copy}
      <p class="verify-status" data-tone={copy.tone}>{copy.title}</p>
      <p>{copy.body}</p>
      {#if form?.error}
        <p class="verify-status" data-tone="error">{form.error}</p>
      {/if}
    {/if}
  </section>
</main>

<style>
  .verify-shell {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 1.5rem;
    background: var(--surface, Canvas);
    color: var(--text, CanvasText);
    font: 16px/1.6 system-ui, sans-serif;
  }

  .verify-card {
    width: min(34rem, 100%);
    padding: 2rem;
    border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
    border-radius: 1rem;
    background: color-mix(in srgb, currentColor 3%, transparent);
  }

  .verify-head {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    margin-bottom: 1rem;
  }

  .verify-icon {
    border-radius: 0.75rem;
  }

  h1 {
    margin: 0;
    font-size: 1.5rem;
    letter-spacing: -0.02em;
  }

  .muted {
    margin: 0.25rem 0 0;
    color: color-mix(in srgb, currentColor 62%, transparent);
  }

  .verify-status {
    margin: 0 0 0.75rem;
    padding: 0.35rem 0.7rem;
    border-radius: 999px;
    font-size: 0.85rem;
    font-weight: 600;
    display: inline-block;
  }

  .verify-status[data-tone="ok"] {
    background: color-mix(in srgb, #22c55e 22%, transparent);
  }

  .verify-status[data-tone="warn"] {
    background: color-mix(in srgb, #f59e0b 22%, transparent);
  }

  .verify-status[data-tone="error"] {
    background: color-mix(in srgb, #ef4444 22%, transparent);
  }

  .verify-status[data-tone="info"] {
    background: color-mix(in srgb, #3b82f6 22%, transparent);
  }

  form {
    display: grid;
    gap: 0.6rem;
    margin: 1.25rem 0;
  }

  label {
    font-weight: 600;
  }

  input {
    padding: 0.65rem 0.8rem;
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
    border-radius: 0.6rem;
    background: transparent;
    color: inherit;
    font: inherit;
  }

  button {
    justify-self: start;
    padding: 0.6rem 1.2rem;
    border: 0;
    border-radius: 0.6rem;
    background: #5865f2;
    color: #fff;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  button:hover {
    background: #4752c4;
  }
</style>
