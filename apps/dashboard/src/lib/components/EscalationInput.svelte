<script lang="ts">
  import { untrack } from "svelte";
  import type { ConfigField } from "#lib/server/modules.js";
  import Button from "./ui/Button.svelte";
  import Field from "./ui/Field.svelte";
  import Notice from "./ui/Notice.svelte";

  interface Entry {
    id: number;
    count: number;
    action: string;
    minutes: number;
  }

  let {
    field,
    value,
  }: {
    field: ConfigField;
    value: unknown;
  } = $props();

  const DefaultTimeoutSeconds = 60;
  const DefaultDurationMinutes = 10;
  const actions = $derived(
    field.choices?.length ? field.choices : ["timeout", "kick", "ban"],
  );

  function initialEntries(raw: unknown): Entry[] {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return [];
    }
    const entries: Entry[] = [];
    let id = 0;
    for (const [key, item] of Object.entries(raw)) {
      const count = Number(key);
      if (!Number.isInteger(count) || count < 1) continue;
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        continue;
      }
      if (!("action" in item) || typeof item.action !== "string") continue;
      const action = actions.includes(item.action) ? item.action : actions[0];
      const seconds =
        "duration" in item &&
        typeof item.duration === "number" &&
        Number.isFinite(item.duration)
          ? item.duration
          : DefaultTimeoutSeconds;
      entries.push({
        id: id++,
        count,
        action,
        minutes: Math.max(1, Math.round(seconds / 60)),
      });
    }
    return entries.sort((a, b) => a.count - b.count);
  }

  const initial = untrack(() => initialEntries(value));
  let entries = $state<Entry[]>(initial);
  let nextId = $state(initial.length);
  let lastValue = untrack(() => value);

  $effect(() => {
    if (value === lastValue) return;
    lastValue = value;
    entries = initialEntries(value);
    nextId = entries.length;
  });

  const rowIssues = $derived.by(() => {
    const counts = new Map<number, number>();
    for (const entry of entries) {
      if (Number.isInteger(entry.count)) {
        counts.set(entry.count, (counts.get(entry.count) ?? 0) + 1);
      }
    }
    const issues = new Map<number, string[]>();
    for (const entry of entries) {
      const problems: string[] = [];
      if (
        !Number.isInteger(entry.count) ||
        entry.count < 1 ||
        entry.count > 1000
      ) {
        problems.push("Warning count must be a whole number from 1 to 1000.");
      } else if ((counts.get(entry.count) ?? 0) > 1) {
        problems.push("Warning counts must be unique.");
      }
      if (!actions.includes(entry.action)) {
        problems.push("Choose a valid action.");
      }
      if (
        entry.action === "timeout" &&
        (!Number.isInteger(entry.minutes) ||
          entry.minutes < 1 ||
          entry.minutes > 40320)
      ) {
        problems.push("Timeout must be a whole number from 1 to 40320.");
      }
      if (problems.length > 0) issues.set(entry.id, problems);
    }
    return issues;
  });

  const issues = $derived(Array.from(rowIssues.values()).flat());

  const serialized = $derived.by(() => {
    if (issues.length > 0) return "";
    const record: Record<string, { action: string; duration: number | null }> =
      {};
    for (const entry of [...entries].sort((a, b) => a.count - b.count)) {
      record[String(entry.count)] = {
        action: entry.action,
        duration:
          entry.action === "timeout"
            ? Math.max(DefaultTimeoutSeconds, Math.round(entry.minutes * 60))
            : null,
      };
    }
    return JSON.stringify(record);
  });

  function nextCount(): number {
    const used = new Set(entries.map((entry) => entry.count));
    let count = 3;
    while (used.has(count)) count++;
    return count;
  }

  function addEntry(): void {
    entries = [
      ...entries,
      {
        id: nextId++,
        count: nextCount(),
        action: actions[0] ?? "timeout",
        minutes: DefaultDurationMinutes,
      },
    ];
  }

  function removeEntry(id: number): void {
    entries = entries.filter((entry) => entry.id !== id);
  }
</script>

<div class="escalation">
  <span class="label">
    {field.label}{#if field.required}<span aria-hidden="true"> *</span>{/if}
  </span>
  <input type="hidden" name={field.key} value={serialized} />
  {#if entries.length === 0}
    <p class="muted empty-note">
      No escalation rules. Warnings only create cases until you add a rule.
    </p>
  {:else}
    <div class="escalation-list">
      {#each entries as entry (entry.id)}
        <div class="escalation-row">
          <Field label="Warnings" for="warn-count-{entry.id}">
            <input
              id="warn-count-{entry.id}"
              type="number"
              min="1"
              max="1000"
              step="1"
              bind:value={entry.count}
              aria-invalid={rowIssues.has(entry.id)}
            />
          </Field>
          <Field label="Action" for="warn-action-{entry.id}">
            <select id="warn-action-{entry.id}" bind:value={entry.action}>
              {#each actions as action (action)}
                <option value={action}>{action}</option>
              {/each}
            </select>
          </Field>
          <Field label="Timeout (minutes)" for="warn-duration-{entry.id}">
            <input
              id="warn-duration-{entry.id}"
              type="number"
              min="1"
              max="40320"
              step="1"
              bind:value={entry.minutes}
              disabled={entry.action !== "timeout"}
              aria-invalid={rowIssues.has(entry.id)}
            />
          </Field>
          <Button
            variant="danger"
            size="sm"
            label="Remove rule for {entry.count} warnings"
            onclick={() => removeEntry(entry.id)}
          >
            Remove
          </Button>
        </div>
      {/each}
    </div>
  {/if}
  {#if issues.length > 0}
    <Notice tone="error" live="assert">{issues.join(" ")}</Notice>
  {/if}
  <div class="actions">
    <Button variant="secondary" size="sm" onclick={addEntry}>
      Add escalation rule
    </Button>
  </div>
  {#if field.description}<span class="hint">{field.description}</span>{/if}
</div>

<style>
  .escalation {
    display: grid;
    gap: var(--space-2);
    grid-column: 1 / -1;
  }

  .label {
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  .empty-note {
    margin: 0;
  }

  .escalation-list {
    display: grid;
    gap: var(--space-3);
  }

  .escalation-row {
    display: grid;
    grid-template-columns:
      minmax(7rem, 0.7fr) minmax(9rem, 1fr) minmax(10rem, 1fr)
      auto;
    gap: var(--space-3);
    align-items: end;
  }

  @media (max-width: 720px) {
    .escalation-row {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
