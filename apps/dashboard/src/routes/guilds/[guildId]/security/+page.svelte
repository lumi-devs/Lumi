<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import ConfirmForm from "#lib/components/ConfirmForm.svelte";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  interface BackupStats {
    roles: number;
    channels: number;
    categories: number;
    text: number;
    voice?: number;
    stages?: number;
    forums?: number;
    media?: number;
    announcements?: number;
    overwrites: number;
  }

  interface BackupChange {
    id: string;
    name: string;
    action: "create" | "update";
    fields: string[];
  }

  function statsSummary(stats?: BackupStats | null): string {
    if (!stats) return "—";
    const parts = [
      `${stats.roles} roles`,
      `${stats.channels} channels`,
      `${stats.categories} categories`,
      `${stats.text} text channels`,
      `${stats.overwrites} permission overwrites`,
    ];
    if (stats.voice) parts.push(`${stats.voice} voice channels`);
    if (stats.stages) parts.push(`${stats.stages} stage channels`);
    if (stats.forums) parts.push(`${stats.forums} forums`);
    if (stats.media) parts.push(`${stats.media} media channels`);
    if (stats.announcements) {
      parts.push(`${stats.announcements} announcement channels`);
    }
    return parts.join(" · ");
  }

  function changeCount(
    changes: BackupChange[],
    action: "create" | "update",
  ): number {
    return changes.filter((change) => change.action === action).length;
  }
</script>

<h2>Security</h2>
<p class="muted">
  Panic controls, backups and recent verification links. Module settings live
  on each module's page, and panic state ends on its own when the timer runs out.
</p>

<FormFeedback {form} />

{#if data.rpcError}
  <Notice tone="warn" live="status" title="Bot unreachable">
    <p>{data.rpcError}</p>
    <p class="hint">
      Panic controls and backups are disabled until the bot answers again.
    </p>
  </Notice>
{/if}

<Panel>
  <h3>Panic mode</h3>
  {#if data.panic}
    <Notice tone="error" live="status" title="Panic mode is active">
      <p>
        Reason: {data.panic.reason}<br />
        Started: {formatDate(data.panic.startedAtIso)}<br />
        Ends: {formatDate(data.panic.untilIso)}<br />
        Locked modules:
        {data.panic.lockedModules.join(", ") || "none"}
      </p>
    </Notice>
    <form method="POST" action="?/endPanic">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <Button variant="danger" type="submit">End panic mode</Button>
    </form>
  {:else}
    <EmptyState
      title="Panic mode is off"
      description="Start it to lock the configured modules and alert owners while you handle an incident."
    />
    <form method="POST" action="?/startPanic">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <div class="form-grid">
        <Field label="Duration (minutes)" for="panic-minutes">
          <input
            id="panic-minutes"
            name="minutes"
            type="number"
            min="1"
            max="1440"
            value="30"
          />
        </Field>
        <Field label="Reason" for="panic-reason" required>
          <input
            id="panic-reason"
            name="reason"
            type="text"
            maxlength="200"
            required
            placeholder="Suspected raid"
          />
        </Field>
      </div>
      <div class="actions actions-spaced">
        <Button variant="danger" type="submit">Start panic mode</Button>
      </div>
    </form>
  {/if}
</Panel>

<Panel>
  <h3>Verification links</h3>
  <p class="hint">
    The bot mints these links when it sends a web verification prompt. Manage
    verification settings on the Verification module page.
  </p>
  {#if data.tokens.length === 0}
    <EmptyState
      title="No verification links yet"
      description="Run /verification send in Discord to deliver a one-time link."
    />
  {:else}
    <Table
      caption="Recent verification links"
      headers={["User", "Status", "Created", "Expires"]}
    >
      {#each data.tokens as token (token.id)}
        <tr>
          <td><code>{token.userId}</code></td>
          <td>
            {#if token.usedAt}
              <Badge tone="ok" text="Used" />
            {:else if token.expired}
              <Badge tone="warn" text="Expired" />
            {:else}
              <Badge text="Pending" />
            {/if}
          </td>
          <td>{formatDate(token.createdAt)}</td>
          <td>{formatDate(token.expiresAt)}</td>
        </tr>
      {/each}
    </Table>
  {/if}
</Panel>

<Panel>
  <h3>Backups</h3>
  {#if data.backups.length === 0}
    <EmptyState
      title="No backups stored"
      description="Turn on scheduled backups on the Backups module page, or create one now from Discord, to keep a copy of roles and channels."
    />
  {:else}
    <Table
      caption="Stored backups"
      headers={["ID", "Reason", "Contents", "Created", ""]}
    >
      {#each data.backups as backup (backup.id)}
        <tr>
          <td><code>{backup.id}</code></td>
          <td>{backup.reason}</td>
          <td class="muted">{statsSummary(backup.stats)}</td>
          <td>{formatDate(backup.createdAt)}</td>
          <td>
            <div class="actions">
              <form method="POST" action="?/previewBackup">
                <input
                  type="hidden"
                  name="_csrf"
                  value={data.csrfToken ?? ""}
                />
                <input type="hidden" name="id" value={backup.id} />
                <Button variant="secondary" size="sm" type="submit">
                  Preview restore
                </Button>
              </form>
              <ConfirmForm
                action="?/deleteBackup"
                csrfToken={data.csrfToken ?? ""}
                buttonLabel="Delete"
                confirmLabel="Delete backup"
                message="Delete this security backup?"
                hidden={[{ name: "id", value: backup.id }]}
                small
              />
            </div>
          </td>
        </tr>
      {/each}
    </Table>
  {/if}

  {#if form?.backupPreview}
    {@const preview = form.backupPreview}
    <div class="subpanel">
      <h3>Restore preview</h3>
      <p class="muted">
        Backup <code>{preview.backup.id}</code> from
        {formatDate(preview.backup.createdAt)} ({preview.backup.reason})
      </p>
      <p class="hint">{statsSummary(preview.backup.stats)}</p>

      <div class="form-grid">
        <div>
          <strong>Roles</strong>
          <p class="hint">
            {changeCount(preview.diff.roles, "create")} create ·
            {changeCount(preview.diff.roles, "update")} update ·
            {preview.diff.unchangedRoles} unchanged
          </p>
          {#if preview.diff.roles.length === 0}
            <p class="hint">No role changes.</p>
          {:else}
            <ul>
              {#each preview.diff.roles as change (change.id)}
                <li>
                  <strong>
                    {change.action === "create" ? "Create" : "Update"}
                  </strong>
                  {change.name}
                  {#if change.fields.length > 0}
                    <span class="hint">({change.fields.join(", ")})</span>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </div>
        <div>
          <strong>Channels</strong>
          <p class="hint">
            {changeCount(preview.diff.channels, "create")} create ·
            {changeCount(preview.diff.channels, "update")} update ·
            {preview.diff.unchangedChannels} unchanged
          </p>
          {#if preview.diff.channels.length === 0}
            <p class="hint">No channel changes.</p>
          {:else}
            <ul>
              {#each preview.diff.channels as change (change.id)}
                <li>
                  <strong>
                    {change.action === "create" ? "Create" : "Update"}
                  </strong>
                  {change.name}
                  {#if change.fields.length > 0}
                    <span class="hint">({change.fields.join(", ")})</span>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      </div>

      {#if preview.diff.warnings.length > 0}
        <Notice tone="warn" live="status" title="Warnings">
          <ul>
            {#each preview.diff.warnings as warning}
              <li>{warning}</li>
            {/each}
          </ul>
        </Notice>
      {/if}

      <p class="hint">
        Existing roles and channels are updated in place. Nothing is deleted.
      </p>

      <div class="actions">
        <form method="POST" action="?/restoreBackup">
          <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
          <input type="hidden" name="id" value={preview.backup.id} />
          <Button variant="danger" type="submit">Confirm restore</Button>
        </form>
        <form method="POST" action="?/cancelRestore">
          <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
          <input type="hidden" name="id" value={preview.backup.id} />
          <Button variant="secondary" type="submit">Reject restore</Button>
        </form>
      </div>
    </div>
  {/if}
</Panel>
