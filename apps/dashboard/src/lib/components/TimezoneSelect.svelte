<script lang="ts">
  interface Props {
    id: string;
    name: string;
    value?: string;
  }

  let { id, name, value = $bindable("") }: Props = $props();

  const fallback = [
    "UTC",
    "Europe/London",
    "Europe/Berlin",
    "Europe/Paris",
    "Europe/Madrid",
    "Europe/Rome",
    "Europe/Warsaw",
    "Europe/Moscow",
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "America/Sao_Paulo",
    "Asia/Dubai",
    "Asia/Karachi",
    "Asia/Kolkata",
    "Asia/Dhaka",
    "Asia/Bangkok",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Australia/Sydney",
    "Pacific/Auckland",
  ];

  function supported(): string[] {
    const intl = Intl as typeof Intl & {
      supportedValuesOf?: (key: string) => string[];
    };
    const zones = intl.supportedValuesOf?.("timeZone") ?? [];
    return zones.length > 0 ? zones : fallback;
  }

  const zones = $derived(
    Array.from(new Set([...supported(), "UTC", value].filter(Boolean))).sort(
      (left, right) => left.localeCompare(right),
    ),
  );
</script>

<input type="hidden" {name} {value} />
<select {id} bind:value>
  <option value="">Server default (UTC)</option>
  {#each zones as zone (zone)}
    <option value={zone}>{zone}</option>
  {/each}
</select>
