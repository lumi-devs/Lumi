<script lang="ts">
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";

  let { data, form } = $props();
</script>

<h2>Server settings</h2>
<p class="muted">
  Prefix and log channels for this server. Module settings are edited on each
  module page.
</p>

<FormFeedback {form} />

<Panel>
  <form method="POST" action="?/save">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    <div class="form-grid">
      <Field
        label="Command prefix"
        for="prefix"
        hint="1–5 characters, no spaces."
        required
      >
        <input
          id="prefix"
          name="prefix"
          type="text"
          maxlength="5"
          value={data.settings.prefix}
          required
        />
      </Field>
      <Field label="Message log channel" for="messageLogChannel">
        <input
          id="messageLogChannel"
          name="messageLogChannel"
          type="text"
          inputmode="numeric"
          value={data.settings.logChannels.message ?? ""}
          placeholder="Channel ID"
        />
      </Field>
      <Field label="Moderation log channel" for="moderationLogChannel">
        <input
          id="moderationLogChannel"
          name="moderationLogChannel"
          type="text"
          inputmode="numeric"
          value={data.settings.logChannels.moderation ?? ""}
          placeholder="Channel ID"
        />
      </Field>
      <Field label="Security log channel" for="securityLogChannel">
        <input
          id="securityLogChannel"
          name="securityLogChannel"
          type="text"
          inputmode="numeric"
          value={data.settings.logChannels.security ?? ""}
          placeholder="Channel ID"
        />
      </Field>
      <Field label="Audit log channel" for="auditLogChannel">
        <input
          id="auditLogChannel"
          name="auditLogChannel"
          type="text"
          inputmode="numeric"
          value={data.settings.logChannels.audit ?? ""}
          placeholder="Channel ID"
        />
      </Field>
      <Field
        label="Enforce permits"
        check
        full
        hint="Administrators and Manage Server no longer bypass permit checks. Turn this on only after your permits are correct."
      >
        <input
          id="enforcePermits"
          name="enforcePermits"
          type="checkbox"
          checked={data.settings.enforcePermits}
        />
      </Field>
    </div>
    <div class="actions actions-spaced">
      <Button type="submit">Save settings</Button>
    </div>
  </form>
</Panel>

<Panel>
  <h3>Stored settings keys</h3>
  {#if data.settingsKeys.length === 0}
    <EmptyState
      title="No settings stored yet"
      description="Saving this form stores the settings for this server."
    />
  {:else}
    <p>
      {#each data.settingsKeys as key, index (key)}<code>
          {key}
        </code>{#if index < data.settingsKeys.length - 1}<span>
            ,
          </span>{/if}{/each}
    </p>
  {/if}
</Panel>
