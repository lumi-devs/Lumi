<script lang="ts">
  import { enhance } from "$app/forms";
  import ConfigFieldInput from "#lib/components/ConfigFieldInput.svelte";
  import ConfirmForm from "#lib/components/ConfirmForm.svelte";
  import EscalationInput from "#lib/components/EscalationInput.svelte";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  const configuredGenerators = $derived(
    new Set(data.tempvc?.generators.map((generator) => generator.channelId)),
  );
  const availableChannels = $derived(
    data.tempvc?.channels.filter(
      (channel) => !configuredGenerators.has(channel.id),
    ) ?? [],
  );

  let saving = $state(false);
  let toggling = $state(false);
  let addingGenerator = $state(false);
</script>

<p><a href="/guilds/{data.guild.id}/modules">← Back to modules</a></p>

<div class="page-hero">
  <div>
    <h2>{data.module.displayName}</h2>
    <p class="muted">
      {data.module.description || "No description"} · version {data.module
        .version}
    </p>
  </div>
  <div class="actions">
    <Badge
      tone={data.module.enabled ? "ok" : "neutral"}
      text={data.module.enabled ? "Enabled" : "Disabled"}
    />
    <form
      method="POST"
      action="?/toggle"
      use:enhance={() => {
        toggling = true;
        return async ({ update }) => {
          toggling = false;
          await update();
        };
      }}
    >
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <input
        type="hidden"
        name="enabled"
        value={data.module.enabled ? "false" : "true"}
      />
      <Button
        variant={data.module.enabled ? "danger" : "primary"}
        size="sm"
        type="submit"
        loading={toggling}
      >
        {data.module.enabled ? "Disable" : "Enable"}
      </Button>
    </form>
  </div>
</div>

<FormFeedback {form} />

{#if data.tempvc}
  <Panel>
    <h3>Generator channels</h3>
    <p class="muted">
      Members who join one of these voice channels get their own temporary
      channel. Add an existing voice channel below.
    </p>

    {#if data.tempvc.channelsError}
      <Notice tone="error" live="status" title="Voice channels unavailable">
        The bot did not return its channel list. Saved generator channels are
        shown without names until the bot reconnects.
      </Notice>
    {/if}

    {#if data.tempvc.generators.length === 0}
      <EmptyState
        title="No generator channels yet"
        description="Add a voice channel below and members who join it get their own temporary channel."
      />
    {:else}
      <Table
        caption="Temporary voice channel generators"
        headers={["Channel", "Name template", "User limit", ""]}
      >
        {#each data.tempvc.generators as generator (generator.channelId)}
          <tr>
            <td>
              {#if generator.name}
                <strong>#{generator.name}</strong>
              {:else}
                <strong>
                  {data.tempvc.channelsError
                    ? "Channel unavailable"
                    : "Unknown channel"}
                </strong>
              {/if}
              <div class="muted"><code>{generator.channelId}</code></div>
            </td>
            <td>{generator.templateName ?? "Server default"}</td>
            <td>{generator.userLimit ?? "Server default"}</td>
            <td>
              <ConfirmForm
                action="?/removeGenerator"
                csrfToken={data.csrfToken ?? ""}
                buttonLabel="Remove"
                confirmLabel="Remove generator"
                message="Remove this generator? Existing channels stay, new ones stop being created."
                hidden={[{ name: "channelId", value: generator.channelId }]}
                small
              />
            </td>
          </tr>
        {/each}
      </Table>
    {/if}

    {#if data.tempvc.channelsError}
      <p class="hint">Reload this page after the bot reconnects.</p>
    {:else if availableChannels.length === 0}
      <EmptyState
        title="No voice channels to add"
        description="Create a voice channel in Discord, then reload this page."
      />
    {:else}
      <form
        method="POST"
        action="?/addGenerator"
        use:enhance={() => {
          addingGenerator = true;
          return async ({ update }) => {
            addingGenerator = false;
            await update();
          };
        }}
      >
        <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
        <div class="form-grid">
          <Field label="Voice channel" for="generator-channel" required>
            <select id="generator-channel" name="channelId" required>
              {#each availableChannels as channel (channel.id)}
                <option value={channel.id}>#{channel.name}</option>
              {/each}
            </select>
          </Field>
          <Field
            label="Name template"
            for="generator-template"
            hint={"Use {user} for the member name. Leave empty to use the server default."}
          >
            <input
              id="generator-template"
              name="templateName"
              type="text"
              maxlength="100"
              placeholder="Server default"
            />
          </Field>
          <Field
            label="User limit"
            for="generator-limit"
            hint="0 means unlimited. Leave empty to use the server default."
          >
            <input
              id="generator-limit"
              name="userLimit"
              type="number"
              min="0"
              max="99"
              placeholder="Server default"
            />
          </Field>
        </div>
        <div class="actions actions-spaced">
          <Button type="submit" loading={addingGenerator}>Add generator</Button>
        </div>
      </form>
    {/if}
  </Panel>
{/if}

<Panel>
  <h3>Configuration</h3>
  {#if data.module.configFields.length === 0}
    <EmptyState
      title="No settings to edit"
      description="This module has no configuration fields. Its settings are managed by the bot or by its own commands."
    />
  {:else}
    <form
      method="POST"
      action="?/save"
      use:enhance={() => {
        saving = true;
        return async ({ update }) => {
          saving = false;
          await update();
        };
      }}
    >
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <div class="form-grid">
        {#each data.module.configFields as field (field.key)}
          {#if field.type === "escalation"}
            <EscalationInput {field} value={data.config[field.key]} />
          {:else}
            <ConfigFieldInput {field} value={data.config[field.key]} />
          {/if}
        {/each}
      </div>
      <div class="actions actions-spaced">
        <Button type="submit" loading={saving}>Save configuration</Button>
      </div>
    </form>
  {/if}
</Panel>

<Panel>
  <h3>Reset configuration</h3>
  <p class="muted">
    Deletes every stored setting for {data.module.displayName} and falls back to its
    defaults.
    {#if data.tempvc}
      This also deletes {data.tempvc.generators.length} generator
      {data.tempvc.generators.length === 1 ? "channel" : "channels"}.
    {/if}
  </p>
  <ConfirmForm
    action="?/reset"
    csrfToken={data.csrfToken ?? ""}
    buttonLabel="Reset settings"
    message="Delete all stored settings for {data.module.displayName}?"
    confirmLabel="Reset settings"
  />
</Panel>
