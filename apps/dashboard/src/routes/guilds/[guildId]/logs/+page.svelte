<script lang="ts">
  import Button from "#lib/components/ui/Button.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";

  let { data, form } = $props();

  const config = $derived(data.config);

  function channelValue(key: string): string {
    const value = config ? (config as Record<string, unknown>)[key] : null;
    return typeof value === "string" ? value : "";
  }

  function toggleValue(key: string): boolean {
    return Boolean(config ? (config as Record<string, unknown>)[key] : false);
  }

  function ignoredSelected(channelId: string): boolean {
    return config ? config.ignoredChannels.includes(channelId) : false;
  }
</script>

<svelte:head>
  <title>Logging · Lumi dashboard</title>
</svelte:head>

<h2>Logging</h2>
<p class="muted">
  Audit log channels and per-event toggles for this server. The bot validates
  every channel against this guild before saving, so an action for another
  server cannot be used as a destination.
</p>

<FormFeedback {form} />

{#if data.configError}
  <Notice tone="error" live="status" title="Logging configuration unavailable">
    The bot did not return the logging config: {data.configError}. Check that the
    Logging module is enabled for this server.
  </Notice>
{:else if !data.channelsAvailable}
  <Notice tone="warn" live="status" title="Channel list unavailable">
    The bot did not return this server's channels, so the pickers are empty.
    Reload the page after the bot reconnects.
  </Notice>
{:else if !config}
  <Notice tone="error" live="status" title="Logging configuration missing">
    The Logging module returned an empty configuration. Reload the page.
  </Notice>
{:else}
  <form method="POST" action="?/save">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />

    <Panel>
      <h3>Log channels</h3>
      <p class="muted">
        Each category posts to its own channel. Message edits and deletes fall
        back to the message channel when their own channel is unset.
      </p>
      <div class="form-grid">
        {#each data.channelFields as field (field.key)}
          <Field
            label={field.label}
            for={`logs-${field.key}`}
            hint={field.hint}
          >
            <select id={`logs-${field.key}`} name={field.key}>
              <option value="">None</option>
              {#each data.destinations as channel (channel.id)}
                <option
                  value={channel.id}
                  selected={channelValue(field.key) === channel.id}
                >
                  #{channel.name}
                </option>
              {/each}
            </select>
          </Field>
        {/each}
      </div>
    </Panel>

    <Panel>
      <h3>Ignored channels</h3>
      <p class="muted">
        Events in these channels are never logged. Hold the platform key to
        select more than one.
      </p>
      <Field
        label="Channels excluded from logging"
        for="logs-ignored"
        hint="Leave empty to log every channel."
      >
        <select id="logs-ignored" name="ignoredChannels" multiple size="8">
          {#each data.destinations as channel (channel.id)}
            <option
              value={channel.id}
              selected={ignoredSelected(channel.id)}
            >
              #{channel.name}
            </option>
          {/each}
        </select>
      </Field>
    </Panel>

    {#each data.toggleGroups as group (group.name)}
      <Panel>
        <h3>{group.name}</h3>
        <div class="form-grid">
          {#each group.toggles as toggle (toggle.key)}
            <Field label={toggle.label} check>
              <input
                name={toggle.key}
                type="checkbox"
                checked={toggleValue(toggle.key)}
              />
            </Field>
          {/each}
        </div>
      </Panel>
    {/each}

    <div class="actions">
      <Button type="submit">Save logging configuration</Button>
    </div>
  </form>
{/if}
