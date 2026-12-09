<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import NodePicker from "#lib/components/NodePicker.svelte";
  import TimezoneSelect from "#lib/components/TimezoneSelect.svelte";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  let selectedNodes = $state<string[]>([]);
</script>

<h2>Permits</h2>
<p class="muted">
  Permits grant or deny command nodes. Lower positions run first. Built-in
  permits cannot be deleted from the dashboard.
</p>

<FormFeedback {form} />

<Panel>
  <h3>Configured permits</h3>
  {#if data.permits.length === 0}
    <EmptyState
      title="No permits yet"
      description="Create one below to grant or deny specific commands."
    />
  {:else}
    <Table
      caption="Configured permits"
      headers={["#", "Name", "Polarity", "Nodes", "Assignments", "Expires"]}
    >
      {#each data.permits as permit (permit.id)}
        <tr>
          <td>{permit.number}</td>
          <td>
            <a href="/guilds/{data.guild.id}/permits/{permit.id}">
              {permit.name}
            </a>
            {#if permit.builtin}<Badge text="Built-in" />{/if}
          </td>
          <td>
            <Badge
              tone={permit.polarity === "Deny" ? "warn" : "ok"}
              text={permit.polarity}
            />
          </td>
          <td><code>{permit.nodes.join(", ")}</code></td>
          <td>{permit.assignments}</td>
          <td>
            {permit.expiresAt ? formatDate(permit.expiresAt) : "Never"}
          </td>
        </tr>
      {/each}
    </Table>
  {/if}
  {#if data.hasMorePermits}
    <Notice
      tone="warn"
      live="off"
      title="Showing the first {data.permitLimit} permits"
    >
      More permits exist for this server. The list is ordered by position, so
      the permits that are not shown have higher positions.
    </Notice>
  {/if}
</Panel>

<Panel>
  <h3>Create permit</h3>
  {#if data.nodes.length === 0}
    <Notice tone="warn" live="status" title="Permission nodes unavailable">
      The bot did not return its permission list, so a permit cannot be created
      right now. Reload this page after the bot reconnects.
    </Notice>
  {/if}
  <form method="POST" action="?/create">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    <div class="form-grid">
      <Field label="Name" for="permit-name" required>
        <input
          id="permit-name"
          name="name"
          type="text"
          maxlength="64"
          required
        />
      </Field>
      <Field label="Polarity" for="permit-polarity">
        <select id="permit-polarity" name="polarity">
          <option value="Grant">Grant</option>
          <option value="Deny">Deny</option>
        </select>
      </Field>
      <Field
        label="Position"
        for="permit-position"
        hint="Lower positions run first."
      >
        <input
          id="permit-position"
          name="position"
          type="number"
          min="0"
          value="0"
        />
      </Field>
      <Field
        label="Expires at"
        for="permit-expires"
        hint="Optional. Interpreted in the selected timezone (UTC unless set)."
      >
        <input id="permit-expires" name="expiresAt" type="datetime-local" />
      </Field>
      <Field
        label="Timezone"
        for="permit-timezone"
        hint="Optional. Defaults to UTC."
      >
        <TimezoneSelect id="permit-timezone" name="timezone" />
      </Field>
      <Field label="Nodes" hint="Choose one or more command nodes." full>
        <NodePicker
          id="permit-nodes"
          name="nodes"
          nodes={data.nodes}
          bind:selected={selectedNodes}
        />
      </Field>
      <Field
        label="Whitelist scopes"
        for="permit-scopes"
        hint="Optional. One security scope per line, for example security.antinuke."
        full
      >
        <textarea
          id="permit-scopes"
          name="whitelistScopes"
          placeholder="security.antinuke"></textarea>
      </Field>
    </div>
    <div class="actions actions-spaced">
      <Button type="submit" disabled={selectedNodes.length === 0}>
        Create permit
      </Button>
      {#if selectedNodes.length === 0}
        <span class="hint">Select at least one node to create the permit.</span>
      {/if}
    </div>
  </form>
</Panel>
