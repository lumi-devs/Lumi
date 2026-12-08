<script lang="ts">
  import Button from "./ui/Button.svelte";
  import EmptyState from "./ui/EmptyState.svelte";

  interface Props {
    id: string;
    name: string;
    nodes?: string[];
    selected?: string[];
    hint?: string;
  }

  let {
    id,
    name,
    nodes = [],
    selected = $bindable([]),
    hint = "Choose one or more permission nodes.",
  }: Props = $props();

  interface NodeGroup {
    key: string;
    label: string;
    nodes: string[];
  }

  let searchQuery = $state("");
  let expandedGroups = $state<Set<string>>(
    new Set(selected.map((node) => namespaceOf(node))),
  );

  function namespaceOf(node: string): string {
    if (node === "*") return "global";
    const index = node.indexOf(".");
    return index === -1 ? "global" : node.slice(0, index);
  }

  function groupLabel(namespace: string): string {
    if (namespace === "global") return "Global";
    return namespace.charAt(0).toUpperCase() + namespace.slice(1);
  }

  const filteredGroups = $derived.by((): NodeGroup[] => {
    const query = searchQuery.trim().toLowerCase();
    const groups = new Map<string, string[]>();
    for (const node of nodes) {
      if (query && !node.toLowerCase().includes(query)) continue;
      const key = namespaceOf(node);
      const bucket = groups.get(key);
      if (bucket) bucket.push(node);
      else groups.set(key, [node]);
    }
    return Array.from(groups.entries())
      .sort(([left], [right]) => {
        if (left === "global") return -1;
        if (right === "global") return 1;
        return groupLabel(left).localeCompare(groupLabel(right));
      })
      .map(([key, groupNodes]) => ({
        key,
        label: groupLabel(key),
        nodes: groupNodes,
      }));
  });

  const searching = $derived(searchQuery.trim().length > 0);
  const visibleCount = $derived(
    filteredGroups.reduce((total, group) => total + group.nodes.length, 0),
  );

  function isExpanded(group: NodeGroup): boolean {
    return searching || expandedGroups.has(group.key);
  }

  function toggleExpanded(group: NodeGroup): void {
    if (expandedGroups.has(group.key)) expandedGroups.delete(group.key);
    else expandedGroups.add(group.key);
    expandedGroups = new Set(expandedGroups);
  }

  function selectedIn(group: NodeGroup): number {
    return group.nodes.filter((node) => selected.includes(node)).length;
  }

  function groupChecked(group: NodeGroup): boolean {
    return group.nodes.every((node) => selected.includes(node));
  }

  function groupMixed(group: NodeGroup): boolean {
    const count = selectedIn(group);
    return count > 0 && count < group.nodes.length;
  }

  function toggleGroup(group: NodeGroup): void {
    if (groupChecked(group)) {
      const remove = new Set(group.nodes);
      selected = selected.filter((node) => !remove.has(node));
      return;
    }
    selected = Array.from(new Set([...selected, ...group.nodes]));
  }

  function toggleNode(node: string): void {
    if (selected.includes(node)) {
      selected = selected.filter((value) => value !== node);
    } else {
      selected = [...selected, node];
    }
  }

  function remove(node: string): void {
    selected = selected.filter((value) => value !== node);
  }

  function clear(): void {
    selected = [];
  }

  function setIndeterminate(
    node: HTMLInputElement,
    value: boolean,
  ): { update: (next: boolean) => void } {
    node.indeterminate = value;
    return {
      update(next: boolean) {
        node.indeterminate = next;
      },
    };
  }
</script>

<input type="hidden" {name} value={selected.join(",")} />
<div class="node-picker" {id}>
  <div class="node-toolbar">
    <input
      type="text"
      placeholder="Search permission nodes..."
      bind:value={searchQuery}
      autocomplete="off"
      aria-label="Search permission nodes"
    />
    {#if selected.length > 0}
      <Button
        variant="ghost"
        size="sm"
        onclick={clear}
        label="Clear selected nodes"
      >
        Clear ({selected.length})
      </Button>
    {/if}
  </div>

  {#if filteredGroups.length === 0}
    <EmptyState
      title="No matching nodes"
      description="Try a different word, or clear the search to see every node."
    />
  {:else}
    <div class="node-groups">
      {#each filteredGroups as group (group.key)}
        <div class="node-group">
          <div class="group-header">
            <button
              type="button"
              class="group-toggle"
              aria-expanded={isExpanded(group)}
              onclick={() => toggleExpanded(group)}
            >
              <span class="chevron" class:open={isExpanded(group)}>▸</span>
              <span class="group-name">{group.label}</span>
              <span class="group-count">
                {selectedIn(group)}/{group.nodes.length}
              </span>
            </button>
            <label class="group-select" title="Select all {group.label}">
              <input
                type="checkbox"
                checked={groupChecked(group)}
                use:setIndeterminate={groupMixed(group)}
                onchange={() => toggleGroup(group)}
              />
              <span class="sr-only">Select all {group.label}</span>
            </label>
          </div>

          {#if isExpanded(group)}
            <div class="group-nodes">
              {#each group.nodes as node (node)}
                <label class="node-option">
                  <input
                    type="checkbox"
                    checked={selected.includes(node)}
                    onchange={() => toggleNode(node)}
                  />
                  <code>{node}</code>
                  {#if node.endsWith(".*")}
                    <span class="node-badge">all</span>
                  {/if}
                </label>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if selected.length > 0}
    <div class="selected-nodes">
      {#each selected as node (node)}
        <span class="node-tag">
          {node}
          <Button
            variant="ghost"
            size="sm"
            label="Remove {node}"
            onclick={() => remove(node)}
          >
            <span aria-hidden="true">×</span>
          </Button>
        </span>
      {/each}
    </div>
  {/if}
  {#if searching}
    <span class="hint">{visibleCount} matching nodes</span>
  {/if}
</div>
<span class="hint">{hint}</span>

<style>
  .node-picker {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .node-toolbar {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }

  .node-toolbar input {
    flex: 1;
  }

  .node-groups {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--color-line);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }

  .node-group + .node-group {
    border-top: 1px solid var(--color-line);
  }

  .group-header {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    background: var(--color-surface-alt);
  }

  .group-toggle {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--tap);
    padding: var(--space-2) var(--space-3);
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    text-align: left;
  }

  .group-toggle:hover {
    background: color-mix(in srgb, var(--color-line) 35%, transparent);
  }

  .chevron {
    display: inline-block;
    width: var(--space-4);
    color: var(--color-muted);
    transition: transform var(--motion-fast) var(--ease);
  }

  .chevron.open {
    transform: rotate(90deg);
  }

  .group-name {
    font-weight: var(--weight-medium);
  }

  .group-count {
    margin-left: auto;
    color: var(--color-muted);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
  }

  .group-select {
    display: flex;
    align-items: center;
    min-height: var(--tap);
    padding: var(--space-2) var(--space-3);
    cursor: pointer;
  }

  .group-nodes {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: var(--space-1) var(--space-4);
    padding: var(--space-2) var(--space-3) var(--space-3);
  }

  .node-option {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: var(--tap);
    padding: var(--space-1) 0;
    font-size: var(--text-sm);
    cursor: pointer;
    border-radius: var(--radius-sm);
  }

  .node-option:hover {
    background: var(--color-surface-alt);
  }

  .node-option code {
    overflow-wrap: anywhere;
  }

  .node-badge {
    margin-left: auto;
    border: 1px solid var(--color-line);
    border-radius: var(--radius-pill);
    padding: 0 var(--space-2);
    color: var(--color-muted);
    font-size: var(--text-xs);
    line-height: var(--leading-body);
  }

  .selected-nodes {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }

  .node-tag {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    background: var(--color-surface-alt);
    border: 1px solid var(--color-line);
    border-radius: var(--radius-sm);
    padding: var(--space-1) var(--space-2);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: var(--text-xs);
  }
</style>
