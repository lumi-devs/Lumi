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
  type Menu = (typeof data.menus)[number];
  type Category = (typeof data.categories)[number];

  function lines(value: unknown): string {
    return Array.isArray(value) ? value.join("\n") : "";
  }

  function questionsText(value: unknown): string {
    if (!Array.isArray(value) || value.length === 0) return "";
    if (value.every((entry) => typeof entry === "string")) {
      return value.join("\n");
    }
    return JSON.stringify(value, null, 2);
  }

  function ticketTone(status: string): "ok" | "warn" | "neutral" {
    if (status === "open") return "ok";
    if (status === "pending") return "warn";
    return "neutral";
  }
</script>

{#snippet menuForm(menu: Menu | null | undefined)}
  {@const uid = `menu-${menu?.id ?? "new"}`}
  <form method="POST" action="?/saveMenu">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    {#if menu}<input type="hidden" name="id" value={menu.id} />{/if}
    <div class="form-grid">
      <Field label="Name" for="{uid}-name" required>
        <input
          id="{uid}-name"
          name="name"
          type="text"
          maxlength="64"
          value={menu?.name ?? ""}
          required
        />
      </Field>
      <Field label="Mode" for="{uid}-mode">
        <select id="{uid}-mode" name="mode">
          <option
            value="multiple"
            selected={(menu?.mode ?? "multiple") === "multiple"}
          >
            Multiple
          </option>
          <option value="single" selected={menu?.mode === "single"}>
            Single
          </option>
        </select>
      </Field>
      <Field
        label="Max selections"
        for="{uid}-max-selections"
        hint="Leave empty for no limit."
      >
        <input
          id="{uid}-max-selections"
          name="maxSelections"
          type="number"
          min="1"
          max="50"
          value={menu?.maxSelections ?? ""}
        />
      </Field>
      <Field
        label="Temporary role duration (seconds)"
        for="{uid}-temp-duration"
        hint="Leave empty for permanent roles."
      >
        <input
          id="{uid}-temp-duration"
          name="tempDurationSeconds"
          type="number"
          min="0"
          max="31536000"
          value={menu?.tempDurationSeconds ?? ""}
        />
      </Field>
      <Field label="Require one selection" check>
        <input
          type="checkbox"
          name="requireOne"
          checked={Boolean(menu?.requireOne)}
        />
      </Field>
      <Field label="Auto toggle" check>
        <input
          type="checkbox"
          name="autoToggle"
          checked={menu ? Boolean(menu.autoToggle) : true}
        />
      </Field>
      <Field label="Description" for="{uid}-description" full>
        <input
          id="{uid}-description"
          name="description"
          type="text"
          maxlength="500"
          value={menu?.description ?? ""}
        />
      </Field>
    </div>
    <div class="actions actions-spaced">
      <Button type="submit">{menu ? "Save menu" : "Create menu"}</Button>
    </div>
  </form>
{/snippet}

{#snippet categoryForm(category: Category | null | undefined)}
  {@const uid = `category-${category?.id ?? "new"}`}
  <form method="POST" action="?/saveCategory">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    {#if category}<input type="hidden" name="id" value={category.id} />{/if}
    <div class="form-grid">
      <Field label="Name" for="{uid}-name" required>
        <input
          id="{uid}-name"
          name="name"
          type="text"
          maxlength="64"
          value={category?.name ?? ""}
          required
        />
      </Field>
      <Field label="Emoji" for="{uid}-emoji">
        <input
          id="{uid}-emoji"
          name="emoji"
          type="text"
          maxlength="32"
          value={category?.emoji ?? ""}
        />
      </Field>
      <Field label="Naming template" for="{uid}-naming-template">
        <input
          id="{uid}-naming-template"
          name="namingTemplate"
          type="text"
          maxlength="100"
          value={category?.namingTemplate ?? "ticket-{user}"}
        />
      </Field>
      <Field label="Default priority" for="{uid}-priority">
        <select id="{uid}-priority" name="defaultPriority">
          {#each ["low", "normal", "high", "urgent"] as priority (priority)}
            <option
              value={priority}
              selected={(category?.defaultPriority ?? "normal") === priority}
            >
              {priority}
            </option>
          {/each}
        </select>
      </Field>
      <Field label="Position" for="{uid}-position">
        <input
          id="{uid}-position"
          name="position"
          type="number"
          min="0"
          max="10000"
          value={category?.position ?? 0}
        />
      </Field>
      <Field label="Enabled" check>
        <input
          type="checkbox"
          name="enabled"
          checked={category ? category.enabled : true}
        />
      </Field>
      <Field label="Description" for="{uid}-description" full>
        <input
          id="{uid}-description"
          name="description"
          type="text"
          maxlength="500"
          value={category?.description ?? ""}
        />
      </Field>
      <Field
        label="Staff role IDs"
        for="{uid}-staff-roles"
        hint="One role ID per line."
      >
        <textarea id="{uid}-staff-roles" name="staffRoleIds"
          >{lines(category?.staffRoleIds ?? [])}</textarea
        >
      </Field>
      <Field
        label="Ping role IDs"
        for="{uid}-ping-roles"
        hint="Roles pinged when a ticket opens."
      >
        <textarea id="{uid}-ping-roles" name="pingRoleIds"
          >{lines(category?.pingRoleIds ?? [])}</textarea
        >
      </Field>
      <Field
        label="Required role IDs"
        for="{uid}-required-roles"
        hint="Roles a member needs before opening this category."
      >
        <textarea id="{uid}-required-roles" name="requiredRoleIds"
          >{lines(category?.requiredRoleIds ?? [])}</textarea
        >
      </Field>
      <Field
        label="Opening message"
        for="{uid}-opening-message"
        hint="Shown at the top of every new ticket in this category."
        full
      >
        <textarea
          id="{uid}-opening-message"
          name="openingMessage"
          maxlength="2000">{category?.openingMessage ?? ""}</textarea
        >
      </Field>
      <Field
        label="Cooldown (seconds)"
        for="{uid}-cooldown"
        hint="Time a member waits before opening another ticket."
      >
        <input
          id="{uid}-cooldown"
          name="cooldownSeconds"
          type="number"
          min="0"
          max="86400"
          value={category?.cooldownSeconds ?? 0}
        />
      </Field>
      <Field
        label="Per-user open limit"
        for="{uid}-member-limit"
        hint="0 uses the server-wide limit only."
      >
        <input
          id="{uid}-member-limit"
          name="memberLimit"
          type="number"
          min="0"
          max="25"
          value={category?.memberLimit ?? 0}
        />
      </Field>
      <Field
        label="Category open limit"
        for="{uid}-total-limit"
        hint="0 means unlimited open tickets in this category."
      >
        <input
          id="{uid}-total-limit"
          name="totalLimit"
          type="number"
          min="0"
          max="500"
          value={category?.totalLimit ?? 0}
        />
      </Field>
      <Field label="Claiming enabled" check>
        <input
          type="checkbox"
          name="claimingEnabled"
          checked={category ? category.claimingEnabled : true}
        />
      </Field>
      <Field label="Feedback enabled" check>
        <input
          type="checkbox"
          name="feedbackEnabled"
          checked={category ? category.feedbackEnabled : true}
        />
      </Field>
      <Field
        label="Questions"
        for="{uid}-questions"
        hint="One text question per line, or a JSON array for menu questions."
        full
      >
        <textarea id="{uid}-questions" name="questions"
          >{questionsText(category?.questions ?? [])}</textarea
        >
      </Field>
    </div>
    <div class="actions actions-spaced">
      <Button type="submit">
        {category ? "Save category" : "Create category"}
      </Button>
    </div>
  </form>
{/snippet}

<h2>Features</h2>
<p class="muted">
  Configure role menus and ticket categories stored in the database. Message
  panels are still sent by the bot.
</p>

<FormFeedback {form} />

{#if data.truncatedSections.length > 0}
  <Notice tone="warn" live="status" title="Showing partial lists">
    These lists are capped at {data.listLimit} items:
    {data.truncatedSections.join(", ")}. Items beyond the cap are hidden here.
  </Notice>
{/if}

<Panel>
  <h3>Role menus</h3>
  {#if data.menus.length === 0}
    <EmptyState
      title="No role menus yet"
      description="Create a menu below, then post it in a channel with the bot to let members pick roles."
    />
  {:else}
    {#each data.menus as menu (menu.id)}
      <div class="subpanel">
        <div class="actions actions-split">
          <div>
            <strong>{menu.name}</strong>
            <Badge text={menu.mode} />
            <div class="muted">
              {menu.description || "No description"} · {menu.options.length} options
            </div>
          </div>
          <ConfirmForm
            action="?/deleteMenu"
            csrfToken={data.csrfToken ?? ""}
            buttonLabel="Delete menu"
            confirmLabel="Delete menu"
            message="Delete this role menu and its options?"
            hidden={[{ name: "id", value: menu.id }]}
            small
          />
        </div>

        {#if menu.options.length > 0}
          <div class="block-spaced">
            <Table
              caption="Options in {menu.name}"
              headers={["Role", "Label", "Emoji", ""]}
            >
              {#each menu.options as option (option.id)}
                <tr>
                  <td><code>{option.roleId}</code></td>
                  <td>{option.label}</td>
                  <td>{option.emoji ?? "—"}</td>
                  <td>
                    <ConfirmForm
                      action="?/deleteOption"
                      csrfToken={data.csrfToken ?? ""}
                      buttonLabel="Remove"
                      confirmLabel="Remove option"
                      message="Remove this role menu option?"
                      hidden={[
                        { name: "groupId", value: menu.id },
                        { name: "optionId", value: option.id },
                      ]}
                      small
                    />
                  </td>
                </tr>
              {/each}
            </Table>
          </div>
        {/if}

        <details>
          <summary>Add option</summary>
          <form method="POST" action="?/addOption">
            <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
            <input type="hidden" name="groupId" value={menu.id} />
            <div class="form-grid">
              <Field label="Role ID" for="option-{menu.id}-role" required>
                <input
                  id="option-{menu.id}-role"
                  name="roleId"
                  type="text"
                  inputmode="numeric"
                  required
                />
              </Field>
              <Field label="Label" for="option-{menu.id}-label" required>
                <input
                  id="option-{menu.id}-label"
                  name="label"
                  type="text"
                  maxlength="80"
                  required
                />
              </Field>
              <Field label="Emoji" for="option-{menu.id}-emoji">
                <input
                  id="option-{menu.id}-emoji"
                  name="emoji"
                  type="text"
                  maxlength="32"
                />
              </Field>
              <Field label="Position" for="option-{menu.id}-position">
                <input
                  id="option-{menu.id}-position"
                  name="position"
                  type="number"
                  min="0"
                  value="0"
                />
              </Field>
              <Field
                label="Description"
                for="option-{menu.id}-description"
                full
              >
                <input
                  id="option-{menu.id}-description"
                  name="description"
                  type="text"
                  maxlength="200"
                />
              </Field>
            </div>
            <div class="actions actions-spaced">
              <Button size="sm" type="submit">Add option</Button>
            </div>
          </form>
        </details>

        <details>
          <summary>Edit menu</summary>
          {@render menuForm(menu)}
        </details>

        <details>
          <summary>Publish menu</summary>
          <form method="POST" action="?/postMenu">
            <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
            <input type="hidden" name="menuId" value={menu.id} />
            <div class="form-grid">
              <Field label="Channel ID" for="post-{menu.id}-channel" required>
                <input
                  id="post-{menu.id}-channel"
                  name="channelId"
                  type="text"
                  inputmode="numeric"
                  required
                />
              </Field>
              <Field label="Style" for="post-{menu.id}-style">
                <select id="post-{menu.id}-style" name="style">
                  <option value="buttons" selected>Buttons</option>
                  <option value="select">Select menu</option>
                </select>
              </Field>
            </div>
            <div class="actions actions-spaced">
              <Button size="sm" type="submit">Post menu</Button>
            </div>
          </form>
          <form method="POST" action="?/refreshMenu">
            <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
            <input type="hidden" name="menuId" value={menu.id} />
            <div class="actions actions-spaced">
              <Button variant="secondary" size="sm" type="submit">
                Refresh posted copies
              </Button>
            </div>
          </form>
        </details>
      </div>
    {/each}
  {/if}
  <details>
    <summary>Create role menu</summary>
    {@render menuForm(null)}
  </details>
</Panel>

<Panel>
  <h3>Ticket categories</h3>
  {#if data.categories.length === 0}
    <EmptyState
      title="No ticket categories yet"
      description="Create a category below to control the questions, limits and staff roles for new tickets."
    />
  {:else}
    {#each data.categories as category (category.id)}
      <div class="subpanel">
        <div class="actions actions-split">
          <div>
            <strong>{category.emoji ?? ""} {category.name}</strong>
            <Badge
              tone={category.enabled ? "ok" : "neutral"}
              text={category.enabled ? "Enabled" : "Disabled"}
            />
            <div class="muted">
              {category.description || "No description"} · priority
              {category.defaultPriority}
            </div>
          </div>
          <ConfirmForm
            action="?/deleteCategory"
            csrfToken={data.csrfToken ?? ""}
            buttonLabel="Delete category"
            confirmLabel="Delete category"
            message="Delete this ticket category?"
            hidden={[{ name: "id", value: category.id }]}
            small
          />
        </div>
        <details>
          <summary>Edit category</summary>
          {@render categoryForm(category)}
        </details>
      </div>
    {/each}
  {/if}
  <details>
    <summary>Create ticket category</summary>
    {@render categoryForm(null)}
  </details>
</Panel>

<Panel>
  <h3>Ticket panels</h3>
  {#if data.panels.length === 0}
    <EmptyState
      title="No ticket panels yet"
      description="A panel posts the category buttons members use to open a ticket."
    />
  {:else}
    <Table
      caption="Ticket panels"
      headers={["Title", "Channel", "Categories", ""]}
    >
      {#each data.panels as panel (panel.id)}
        <tr>
          <td>{panel.title}</td>
          <td><code>{panel.channelId}</code></td>
          <td>{panel.categoryIds.length}</td>
          <td>
            <ConfirmForm
              action="?/deletePanel"
              csrfToken={data.csrfToken ?? ""}
              buttonLabel="Delete"
              confirmLabel="Delete panel"
              message="Delete this ticket panel?"
              hidden={[{ name: "id", value: panel.id }]}
              small
            />
          </td>
        </tr>
      {/each}
    </Table>
  {/if}
  <details>
    <summary>Create ticket panel record</summary>
    <form method="POST" action="?/savePanel">
      <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
      <div class="form-grid">
        <Field label="Channel ID" for="panel-new-channel" required>
          <input
            id="panel-new-channel"
            name="channelId"
            type="text"
            inputmode="numeric"
            required
          />
        </Field>
        <Field label="Title" for="panel-new-title" required>
          <input
            id="panel-new-title"
            name="title"
            type="text"
            maxlength="100"
            required
          />
        </Field>
        <Field label="Description" for="panel-new-description" full>
          <textarea
            id="panel-new-description"
            name="description"
            maxlength="1000"></textarea>
        </Field>
        <Field
          label="Category IDs"
          for="panel-new-categories"
          hint="One category ID per line."
          full
        >
          <textarea id="panel-new-categories" name="categoryIds"></textarea>
        </Field>
      </div>
      <div class="actions actions-spaced">
        <Button type="submit">Create panel record</Button>
      </div>
    </form>
  </details>
</Panel>

<Panel>
  <h3>Recent tickets</h3>
  {#if data.tickets.length === 0}
    <EmptyState
      title="No tickets yet"
      description="Tickets appear here after a member opens one from a ticket panel."
    />
  {:else}
    <Table
      caption="Recent tickets"
      headers={[
        "Ticket",
        "User",
        "Category",
        "Status",
        "Priority",
        "Last activity",
        "",
      ]}
    >
      {#each data.tickets as ticket (ticket.id)}
        <tr>
          <td><code>{ticket.channelId}</code></td>
          <td><code>{ticket.userId}</code></td>
          <td>{ticket.categoryName ?? "—"}</td>
          <td>
            <Badge text={ticket.status} tone={ticketTone(ticket.status)} />
          </td>
          <td>{ticket.priority}</td>
          <td>{formatDate(ticket.lastActivityAt)}</td>
          <td>
            {#if ticket.status === "open"}
              <div class="actions">
                <form method="POST" action="?/claimTicket">
                  <input
                    type="hidden"
                    name="_csrf"
                    value={data.csrfToken ?? ""}
                  />
                  <input type="hidden" name="ticketId" value={ticket.id} />
                  <input
                    type="hidden"
                    name="mode"
                    value={ticket.claimedBy ? "release" : "claim"}
                  />
                  <Button variant="secondary" size="sm" type="submit">
                    {ticket.claimedBy ? "Release" : "Claim"}
                  </Button>
                </form>
                <ConfirmForm
                  action="?/closeTicket"
                  csrfToken={data.csrfToken ?? ""}
                  buttonLabel="Close"
                  confirmLabel="Close ticket"
                  message="Close this ticket and archive its thread?"
                  hidden={[{ name: "ticketId", value: ticket.id }]}
                  small
                />
              </div>
            {/if}
          </td>
        </tr>
      {/each}
    </Table>
  {/if}
</Panel>
