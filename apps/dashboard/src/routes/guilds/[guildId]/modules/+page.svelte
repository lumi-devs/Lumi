<script lang="ts">
  import { enhance } from "$app/forms";
  import ConfirmForm from "#lib/components/ConfirmForm.svelte";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  type ModuleItem = (typeof data.groups)[number]["modules"][number];

  let enabledOverrides = $state<Record<string, boolean>>({});
  let pendingModules = $state<Record<string, boolean>>({});

  function moduleEnabled(module: { name: string; enabled: boolean }) {
    return enabledOverrides[module.name] ?? module.enabled;
  }

  function enabledCount(modules: Array<{ name: string; enabled: boolean }>) {
    return modules.filter((module) => moduleEnabled(module)).length;
  }
</script>

{#snippet toggleForm(module: ModuleItem)}
  <form
    method="POST"
    action="?/toggle"
    use:enhance={() => {
      pendingModules[module.name] = true;
      return async ({ result, update }) => {
        if (result.type === "success") {
          enabledOverrides[module.name] = !moduleEnabled(module);
        }
        pendingModules[module.name] = false;
        await update();
      };
    }}
  >
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    <input type="hidden" name="module" value={module.name} />
    <input
      type="hidden"
      name="enabled"
      value={moduleEnabled(module) ? "false" : "true"}
    />
    <Button
      variant={moduleEnabled(module) ? "danger" : "primary"}
      size="sm"
      type="submit"
      loading={pendingModules[module.name]}
      label="{moduleEnabled(module)
        ? 'Disable'
        : 'Enable'} {module.displayName}"
    >
      {moduleEnabled(module) ? "Disable" : "Enable"}
    </Button>
  </form>
{/snippet}

<h2>Modules</h2>
<p class="muted">
  Modules are grouped by category. A disabled module keeps its configuration;
  its commands and listeners do not run.
</p>

<FormFeedback {form} />

{#if !data.catalogAvailable}
  <Notice tone="error" live="status" title="Module catalog unavailable">
    The dashboard cannot reach the bot. Restore the bot connection, then reload
    this page.
  </Notice>
{/if}

{#if data.groups.length === 0}
  <Panel>
    <EmptyState
      title="No modules to show"
      description={data.catalogAvailable
        ? "No bundled modules are installed on this server."
        : "The module list loads once the bot is reachable."}
    />
  </Panel>
{:else}
  {#each data.groups as group (group.category)}
    {@const enabledTotal = enabledCount(group.modules)}
    <Panel ariaLabel="{group.category} modules">
      <h3>
        {group.category}
        <Badge
          tone={enabledTotal === group.modules.length ? "ok" : "neutral"}
          text="{enabledTotal} of {group.modules.length} enabled"
        />
      </h3>
      <Table
        caption="{group.category} modules"
        headers={["Module", "State", ""]}
      >
        {#each group.modules as module (module.name)}
          <tr>
            <td>
              <strong>{module.displayName}</strong>
              <div class="muted">
                {module.description || "No description"} · v{module.version}
                · <code>{module.name}</code>
              </div>
            </td>
            <td>
              <Badge
                tone={moduleEnabled(module) ? "ok" : "neutral"}
                text={moduleEnabled(module) ? "Enabled" : "Disabled"}
              />
            </td>
            <td>
              <div class="actions">
                <Button
                  href="/guilds/{data.guild.id}/modules/{module.name}"
                  variant="secondary"
                  size="sm"
                  label="Configure {module.displayName}"
                >
                  Configure
                </Button>
                {@render toggleForm(module)}
              </div>
            </td>
          </tr>
        {/each}
      </Table>
    </Panel>
  {/each}
{/if}

{#if data.unknownModules.length > 0}
  <Panel>
    <h3>Entries without a module</h3>
    <p class="muted">
      These settings point to modules that are no longer installed. The bot
      ignores them; remove them to clean up.
    </p>
    <Table caption="Stale module entries" headers={["Module", "State", ""]}>
      {#each data.unknownModules as module (module.name)}
        <tr>
          <td><code>{module.name}</code></td>
          <td>
            <Badge
              tone={module.enabled ? "ok" : "neutral"}
              text={module.enabled ? "Enabled" : "Disabled"}
            />
          </td>
          <td>
            <ConfirmForm
              action="?/removeUnknown"
              csrfToken={data.csrfToken ?? ""}
              buttonLabel="Remove entry"
              confirmLabel="Remove entry"
              message="Remove this stale module entry?"
              hidden={[{ name: "module", value: module.name }]}
              small
            />
          </td>
        </tr>
      {/each}
    </Table>
  </Panel>
{/if}
