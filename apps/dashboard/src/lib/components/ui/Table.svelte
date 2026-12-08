<script lang="ts">
  import type { Snippet } from "svelte";

  interface Props {
    /** Screen-reader only table caption. Required. */
    caption: string;
    /** Column labels. Pass "" for an action column; it renders an sr-only "Actions" header. */
    headers: string[];
    children: Snippet;
  }

  let { caption, headers, children }: Props = $props();
</script>

<div class="table-wrap">
  <table>
    <caption class="sr-only">{caption}</caption>
    <thead>
      <tr>
        {#each headers as header}
          <th scope="col">
            {#if header}{header}{:else}<span class="sr-only">Actions</span>{/if}
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {@render children()}
    </tbody>
  </table>
</div>

<style>
  .table-wrap {
    max-width: 100%;
  }
</style>
