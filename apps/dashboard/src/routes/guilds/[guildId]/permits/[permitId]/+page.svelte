<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import ConfirmForm from "#lib/components/ConfirmForm.svelte";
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

  function jsonValue(value: unknown): string {
    if (value === null || value === undefined) return "";
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return "";
    }
  }

  function localDate(value: string | null): string {
    return value ? value.slice(0, 16) : "";
  }
</script>

<p><a href="/guilds/{data.guild.id}/permits">← Back to permits</a></p>

<div class="page-hero">
  <div>
    <h2>Permit #{data.permit.number} · {data.permit.name}</h2>
    <p class="muted">
      {data.permit.polarity} · position {data.permit.position} · updated
      {formatDate(data.permit.updatedAt)}
      {#if data.permit.builtin}
        <Badge text="Built-in" />
      {/if}
    </p>
  </div>
</div>

<FormFeedback {form} />

{#if data.permit.builtin}
  <Notice tone="warn" live="status" title="Built-in permit">
    Its definition cannot be edited or deleted from the dashboard, but you can
    still manage assignments.
  </Notice>
{/if}

<Panel>
  <h3>Definition</h3>
  <form method="POST" action="?/update">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    <fieldset disabled={data.permit.builtin}>
      <div class="form-grid">
        <Field label="Name" for="p-name" required>
          <input
            id="p-name"
            name="name"
            type="text"
            maxlength="64"
            value={data.permit.name}
            required
          />
        </Field>
        <Field label="Polarity" for="p-polarity">
          <select id="p-polarity" name="polarity">
            <option value="Grant" selected={data.permit.polarity === "Grant"}>
              Grant
            </option>
            <option value="Deny" selected={data.permit.polarity === "Deny"}>
              Deny
            </option>
          </select>
        </Field>
        <Field
          label="Position"
          for="p-position"
          hint="Lower positions run first."
        >
          <input
            id="p-position"
            name="position"
            type="number"
            min="0"
            value={data.permit.position}
          />
        </Field>
        <Field
          label="Expires at"
          for="p-expires"
          hint="Optional. Interpreted in the selected timezone (UTC unless set)."
        >
          <input
            id="p-expires"
            name="expiresAt"
            type="datetime-local"
            value={localDate(data.permit.expiresAt)}
          />
        </Field>
        <Field
          label="Timezone"
          for="p-timezone"
          hint="Optional. Defaults to UTC."
        >
          <TimezoneSelect
            id="p-timezone"
            name="timezone"
            value={data.permit.timezone ?? ""}
          />
        </Field>
        <Field label="Nodes" full>
          <NodePicker
            id="p-nodes"
            name="nodes"
            nodes={data.nodes}
            selected={[...data.permit.nodes]}
          />
        </Field>
        <Field
          label="Whitelist scopes"
          for="p-scopes"
          hint="Optional. One security scope per line, for example security.antinuke."
          full
        >
          <textarea id="p-scopes" name="whitelistScopes"
            >{data.permit.whitelistScopes.join("\n")}</textarea
          >
        </Field>
        <Field
          label="Schedule (raw JSON)"
          for="p-schedule"
          hint="Advanced. Keep the existing shape when editing."
          full
        >
          <textarea id="p-schedule" name="schedule" spellcheck="false"
            >{jsonValue(data.permit.schedule)}</textarea
          >
        </Field>
        <Field
          label="Conditions (raw JSON)"
          for="p-conditions"
          hint="Advanced. Keep the existing shape when editing."
          full
        >
          <textarea id="p-conditions" name="conditions" spellcheck="false"
            >{jsonValue(data.permit.conditions)}</textarea
          >
        </Field>
      </div>
      {#if !data.permit.builtin}
        <div class="actions actions-spaced">
          <Button type="submit">Save changes</Button>
        </div>
      {/if}
    </fieldset>
  </form>
  {#if !data.permit.builtin}
    <div class="block-spaced">
      <ConfirmForm
        action="?/delete"
        csrfToken={data.csrfToken ?? ""}
        buttonLabel="Delete permit"
        confirmLabel="Delete permit"
        message="Delete this permit and all of its assignments? This cannot be undone."
      />
    </div>
  {/if}
</Panel>

<Panel>
  <h3>Assignments</h3>
  {#if data.permit.assignments.length === 0}
    <EmptyState
      title="No targets assigned"
      description="Assign a user, role or channel below to apply this permit."
    />
  {:else}
    <Table
      caption="Permit assignments"
      headers={["Type", "Target", "Granted by", "Granted", "Expires", ""]}
    >
      {#each data.permit.assignments as assignment (assignment.id)}
        <tr>
          <td><Badge text={assignment.targetType} /></td>
          <td><code>{assignment.targetId}</code></td>
          <td>{assignment.grantedBy}</td>
          <td>{formatDate(assignment.grantedAt)}</td>
          <td>
            {assignment.expiresAt ? formatDate(assignment.expiresAt) : "Never"}
          </td>
          <td>
            <form method="POST" action="?/unassign">
              <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
              <input type="hidden" name="assignmentId" value={assignment.id} />
              <Button
                variant="secondary"
                size="sm"
                type="submit"
                label="Remove assignment for {assignment.targetId}"
              >
                Remove
              </Button>
            </form>
          </td>
        </tr>
      {/each}
    </Table>
  {/if}

  <h3 class="section-spaced">Assign a target</h3>
  <form method="POST" action="?/assign">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    <div class="form-grid">
      {#if data.permit.builtin}
        <input type="hidden" name="targetType" value="USER" />
        <p class="muted full-note">
          Built-in permits can only be assigned to users.
        </p>
      {:else}
        <Field label="Target type" for="a-type">
          <select id="a-type" name="targetType">
            <option value="USER">User</option>
            <option value="ROLE">Role</option>
            <option value="CHANNEL">Channel</option>
          </select>
        </Field>
      {/if}
      <Field
        label={data.permit.builtin ? "User ID" : "Target ID"}
        for="a-id"
        required
      >
        <input
          id="a-id"
          name="targetId"
          type="text"
          inputmode="numeric"
          required
        />
      </Field>
      <Field
        label="Expires at"
        for="a-expires"
        hint="Optional. Interpreted in this permit's timezone."
      >
        <input id="a-expires" name="expiresAt" type="datetime-local" />
      </Field>
    </div>
    <div class="actions actions-spaced">
      <Button type="submit">Assign</Button>
    </div>
  </form>
</Panel>
