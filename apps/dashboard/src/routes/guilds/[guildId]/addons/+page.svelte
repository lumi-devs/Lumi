<script lang="ts">
  import ConfirmForm from "#lib/components/ConfirmForm.svelte";
  import { formatDate } from "#lib/format.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();
</script>

<h2>Add-ons</h2>
<Notice live="off">
  The bot clones, installs and mounts add-ons. The dashboard only calls its
  add-on API.
</Notice>

<FormFeedback {form} />

{#if !data.catalog}
  <Notice tone="error" live="status" title="Add-on state unavailable">
    The dashboard cannot reach the bot, so repositories and installed modules
    cannot be read: {data.rpcError}. Reload this page after the bot reconnects.
  </Notice>
{:else}
  {@const catalog = data.catalog}
  <Panel>
    <h3>Repositories</h3>
    {#if catalog.repos.length === 0}
      <EmptyState
        title="No repositories registered"
        description="Register a repository below to install add-ons from it."
      />
    {:else}
      {#each catalog.repos as repo (repo.id)}
        <div class="subpanel">
          <div class="actions actions-split">
            <div>
              <strong>{repo.name}</strong>
              <Badge text="{repo.installed} modules" />
              <div class="muted">
                <code>{repo.url}</code>
                {#if repo.branch}· branch <code>{repo.branch}</code>{/if}
                {#if repo.commit}· <code>{repo.commit.slice(0, 12)}</code>{/if}
              </div>
            </div>
            <div class="actions">
              <form method="POST" action="?/updateRepo">
                <input
                  type="hidden"
                  name="_csrf"
                  value={data.csrfToken ?? ""}
                />
                <input type="hidden" name="name" value={repo.name} />
                <Button variant="secondary" size="sm" type="submit">
                  Update from remote
                </Button>
              </form>
              <ConfirmForm
                action="?/removeRepo"
                csrfToken={data.csrfToken ?? ""}
                buttonLabel="Remove repository"
                message="Remove this repository? Uninstall its add-ons first."
                confirmLabel="Remove repository"
                hidden={[{ name: "name", value: repo.name }]}
                small
              />
            </div>
          </div>

          {#if repo.candidates.length > 0}
            <div class="block-spaced">
              <Table
                caption="Add-ons in {repo.name}"
                headers={["Candidate", "Version", "State", ""]}
              >
                {#each repo.candidates as candidate (candidate.name)}
                  <tr>
                    <td>
                      <strong>{candidate.displayName}</strong>
                      <div class="muted"><code>{candidate.name}</code></div>
                    </td>
                    <td>{candidate.version}</td>
                    <td>
                      <Badge
                        tone={candidate.installed ? "ok" : "neutral"}
                        text={candidate.installed ? "Installed" : "Available"}
                      />
                    </td>
                    <td>
                      {#if !candidate.installed}
                        <form method="POST" action="?/install">
                          <input
                            type="hidden"
                            name="_csrf"
                            value={data.csrfToken ?? ""}
                          />
                          <input type="hidden" name="repo" value={repo.name} />
                          <input
                            type="hidden"
                            name="name"
                            value={candidate.name}
                          />
                          <Button size="sm" type="submit">Install</Button>
                        </form>
                      {/if}
                    </td>
                  </tr>
                {/each}
              </Table>
            </div>
          {/if}

          <details>
            <summary>Install by name</summary>
            <form method="POST" action="?/install">
              <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
              <input type="hidden" name="repo" value={repo.name} />
              <div class="form-grid">
                <Field
                  label="Module name"
                  for="install-{repo.id}-name"
                  hint="Read from the repository manifest by the bot."
                  required
                >
                  <input
                    id="install-{repo.id}-name"
                    name="name"
                    type="text"
                    required
                  />
                </Field>
              </div>
              <div class="actions actions-spaced">
                <Button size="sm" type="submit">Install add-on</Button>
              </div>
            </form>
          </details>
        </div>
      {/each}
    {/if}

    <details>
      <summary>Register repository</summary>
      <form method="POST" action="?/addRepo">
        <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
        <div class="form-grid">
          <Field
            label="Name"
            for="repo-new-name"
            hint="Lowercase letters, digits and dashes."
            required
          >
            <input id="repo-new-name" name="name" type="text" required />
          </Field>
          <Field label="HTTPS URL" for="repo-new-url" required>
            <input id="repo-new-url" name="url" type="url" required />
          </Field>
          <Field label="Branch" for="repo-new-branch" hint="Optional.">
            <input id="repo-new-branch" name="branch" type="text" />
          </Field>
        </div>
        <div class="actions actions-spaced">
          <Button type="submit">Clone repository</Button>
        </div>
      </form>
    </details>
  </Panel>

  <Panel>
    <h3>Installed modules</h3>
    {#if catalog.installed.length === 0}
      <EmptyState
        title="No add-on modules installed"
        description="Install one from a repository above to add commands to the bot."
      />
    {:else}
      <Table
        caption="Installed add-on modules"
        headers={["Module", "Repo", "Version", "Commit", "Installed", ""]}
      >
        {#each catalog.installed as module (module.name)}
          <tr>
            <td>
              <strong>{module.name}</strong>
              {#if module.pinned}<Badge tone="warn" text="Pinned" />{/if}
            </td>
            <td>{module.repoName}</td>
            <td>{module.version ?? "—"}</td>
            <td><code>{module.commit?.slice(0, 12) ?? "—"}</code></td>
            <td>{formatDate(module.installedAt)}</td>
            <td>
              <div class="actions">
                <Button
                  variant="secondary"
                  size="sm"
                  href="/guilds/{data.guild.id}/modules/{module.name}"
                  label="Configure {module.name}"
                >
                  Configure
                </Button>
                <form method="POST" action="?/pin">
                  <input
                    type="hidden"
                    name="_csrf"
                    value={data.csrfToken ?? ""}
                  />
                  <input type="hidden" name="name" value={module.name} />
                  <input
                    type="hidden"
                    name="pinned"
                    value={module.pinned ? "false" : "true"}
                  />
                  <Button variant="secondary" size="sm" type="submit">
                    {module.pinned ? "Unpin" : "Pin"}
                  </Button>
                </form>
                <ConfirmForm
                  action="?/uninstall"
                  csrfToken={data.csrfToken ?? ""}
                  buttonLabel="Uninstall"
                  message="Uninstall {module.name}? Its configuration is kept in the database."
                  confirmLabel="Uninstall"
                  hidden={[{ name: "name", value: module.name }]}
                  small
                />
              </div>
            </td>
          </tr>
        {/each}
      </Table>
    {/if}
  </Panel>
{/if}
