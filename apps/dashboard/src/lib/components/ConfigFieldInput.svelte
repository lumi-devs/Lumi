<script lang="ts">
  import type { ConfigField } from "#lib/server/modules.js";
  import Field from "./ui/Field.svelte";

  interface Props {
    field: ConfigField;
    value: unknown;
  }

  let { field, value }: Props = $props();

  const id = $derived(`cfg_${field.key}`);
  const multi = $derived(
    field.type === "multi-channel" ||
      field.type === "multi-role" ||
      field.type === "multi-string",
  );

  const hint = $derived.by(() => {
    const parts: string[] = [];
    if (field.description) parts.push(field.description);
    if (field.type === "channel") {
      parts.push(
        "Channel ID. In Discord, turn on Developer Mode, right-click the channel and choose Copy ID.",
      );
    } else if (field.type === "role") {
      parts.push(
        "Role ID. In Discord, turn on Developer Mode, right-click the role and choose Copy ID.",
      );
    } else if (field.type === "multi-channel") {
      parts.push("Channel IDs, one per line or comma-separated.");
    } else if (field.type === "multi-role") {
      parts.push("Role IDs, one per line or comma-separated.");
    } else if (field.type === "multi-string") {
      parts.push("One value per line.");
    }
    if (field.type === "json") {
      parts.push("Raw JSON. Keep the existing shape when editing.");
    }
    return parts.join(" ");
  });

  function textValue(): string {
    if (value === undefined || value === null) return "";
    if (multi) {
      return Array.isArray(value) ? value.join("\n") : String(value);
    }
    if (field.type === "json") {
      try {
        return JSON.stringify(value, null, 2);
      } catch {
        return String(value);
      }
    }
    return String(value);
  }
</script>

<Field
  label={field.label}
  for={id}
  {hint}
  required={field.required}
  full={field.type === "json" || multi}
  check={field.type === "boolean"}
>
  {#if field.type === "boolean"}
    <input {id} name={field.key} type="checkbox" checked={Boolean(value)} />
  {:else if field.type === "select" && field.choices?.length}
    <select
      {id}
      name={field.key}
      required={field.required}
      aria-required={field.required ?? false}
    >
      {#each field.choices as choice (choice)}
        <option value={choice} selected={String(value ?? "") === choice}>
          {choice}
        </option>
      {/each}
    </select>
  {:else if field.type === "json"}
    <textarea
      {id}
      name={field.key}
      rows="8"
      spellcheck="false"
      required={field.required}
      aria-required={field.required ?? false}>{textValue()}</textarea
    >
  {:else if multi}
    <textarea
      {id}
      name={field.key}
      rows="4"
      placeholder={field.type === "multi-string"
        ? "One value per line"
        : "One value per line, or comma-separated"}
      required={field.required}
      aria-required={field.required ?? false}>{textValue()}</textarea
    >
  {:else if field.type === "number"}
    <input
      {id}
      name={field.key}
      type="number"
      value={textValue()}
      step={field.integer === false ? "any" : "1"}
      min={field.min}
      max={field.max}
      required={field.required}
      aria-required={field.required ?? false}
    />
  {:else if field.type === "channel"}
    <input
      {id}
      name={field.key}
      type="text"
      inputmode="numeric"
      placeholder="Channel ID"
      value={textValue()}
      required={field.required}
      aria-required={field.required ?? false}
    />
  {:else if field.type === "role"}
    <input
      {id}
      name={field.key}
      type="text"
      inputmode="numeric"
      placeholder="Role ID"
      value={textValue()}
      required={field.required}
      aria-required={field.required ?? false}
    />
  {:else}
    <input
      {id}
      name={field.key}
      type="text"
      value={textValue()}
      required={field.required}
    />
  {/if}
</Field>
