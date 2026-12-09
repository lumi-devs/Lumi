<script lang="ts">
  import { formatDate } from "#lib/format.js";
  import { SnowflakePatternSource } from "#lib/snowflake.js";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import FormFeedback from "#lib/components/ui/FormFeedback.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Table from "#lib/components/ui/Table.svelte";

  let { data, form } = $props();

  const symbol = $derived(data.state?.currency.symbol ?? "");
  const lottery = $derived(data.state?.lottery ?? null);
  const leaderboard = $derived(data.leaderboard);
  const page = $derived(leaderboard?.page ?? 1);
  const totalPages = $derived(leaderboard?.totalPages ?? 1);

  function money(value: string): string {
    return symbol ? `${symbol} ${value}` : value;
  }

  function ledgerDirection(row: {
    fromUserId: string | null;
    toUserId: string | null;
  }): "transfer" | "out" | "in" {
    if (row.fromUserId && row.toUserId) return "transfer";
    return row.fromUserId ? "out" : "in";
  }
</script>

<svelte:head>
  <title>Economy · Lumi dashboard</title>
</svelte:head>

<h2>Economy</h2>
<p class="muted">
  Balances come from the bot's database; the leaderboard and lottery state come
  from the Economy module. Balance changes are applied by the bot with an audit
  record.
</p>

<FormFeedback {form} />

<div class="stats">
  <div class="stat">
    <strong>{money(data.totals.wallet)}</strong>
    <span>Wallet total</span>
  </div>
  <div class="stat">
    <strong>{money(data.totals.bank)}</strong>
    <span>Bank total</span>
  </div>
  <div class="stat">
    <strong>{data.totals.accounts}</strong>
    <span>Members with an account</span>
  </div>
  <div class="stat">
    <strong>{money(data.totals.earned)}</strong>
    <span>Earned all time</span>
  </div>
  <div class="stat">
    <strong>{money(data.totals.spent)}</strong>
    <span>Spent all time</span>
  </div>
</div>

<Panel>
  <h3>Leaderboard</h3>
  {#if data.leaderboardError}
    <Notice tone="error" live="status" title="Leaderboard unavailable">
      The bot did not return the leaderboard: {data.leaderboardError}. Check
      that the Economy module is enabled.
    </Notice>
  {:else if leaderboard && leaderboard.rows.length > 0}
    <Table
      caption="Richest members in this server"
      headers={["#", "Member", "Balance"]}
    >
      {#each leaderboard.rows as row, index (row.userId)}
        <tr>
          <td>{(leaderboard.page - 1) * leaderboard.perPage + index + 1}</td>
          <td>
            {#if row.name}
              {row.name}
            {:else}
              <code>{row.userId}</code>
            {/if}
          </td>
          <td>{money(row.balance)}</td>
        </tr>
      {/each}
    </Table>
    {#if totalPages > 1}
      <div class="pagination">
        <span>Page {page} of {totalPages}</span>
        <span class="actions">
          {#if page > 1}
            <Button href="?page={page - 1}" variant="secondary" size="sm">
              Previous
            </Button>
          {/if}
          {#if page < totalPages}
            <Button href="?page={page + 1}" variant="secondary" size="sm">
              Next
            </Button>
          {/if}
        </span>
      </div>
    {/if}
  {:else}
    <EmptyState
      title="Nobody has currency yet"
      description="Members appear here after they earn currency with /daily, /work, or an adjustment."
    />
  {/if}
</Panel>

<Panel>
  <h3>Lottery</h3>
  {#if data.stateError}
    <Notice tone="error" live="status" title="Lottery state unavailable">
      The bot did not return the lottery state: {data.stateError}.
    </Notice>
  {:else if lottery}
    <div class="actions actions-spaced">
      <Badge
        tone={lottery.enabled ? "ok" : "neutral"}
        text={lottery.enabled ? "Enabled" : "Disabled"}
      />
      <span class="muted">
        Ticket {money(String(lottery.ticketPrice))} · Pool limit
        {lottery.maxTickets} · Per member {lottery.maxTicketsPerUser || "∞"}
      </span>
    </div>
    {#if lottery.pool}
      <Table
        caption="Current lottery pool"
        headers={["Draw", "Tickets sold", "Participants", "Pot", "Draws"]}
      >
        <tr>
          <td><code>{lottery.pool.drawId}</code></td>
          <td>{lottery.pool.totalTickets}</td>
          <td>{lottery.pool.participants}</td>
          <td>{money(lottery.pool.pot)}</td>
          <td>{formatDate(lottery.pool.drawAt)}</td>
        </tr>
      </Table>
    {:else}
      <p class="muted">No pool is open right now.</p>
    {/if}
    {#if lottery.lastDraw}
      <h4>Last draw</h4>
      <Table
        caption="Most recent lottery draw"
        headers={["Winner", "Payout", "Burned", "Tickets", "Drawn"]}
      >
        <tr>
          <td><code>{lottery.lastDraw.winnerId}</code></td>
          <td>{money(lottery.lastDraw.payout)}</td>
          <td>{money(lottery.lastDraw.burned)}</td>
          <td>{lottery.lastDraw.totalTickets}</td>
          <td>{formatDate(lottery.lastDraw.drawnAt)}</td>
        </tr>
      </Table>
    {/if}
  {:else}
    <p class="muted">Lottery state is unavailable while the bot is offline.</p>
  {/if}
</Panel>

<Panel>
  <h3>Recent transactions</h3>
  {#if data.transactions.length === 0}
    <EmptyState
      title="No transactions yet"
      description="Rewards, transfers, shop purchases, and adjustments appear here."
    />
  {:else}
    <Table
      caption="Most recent economy transactions"
      headers={["Type", "Direction", "Amount", "From", "To", "Reason", "When"]}
    >
      {#each data.transactions as row (row.id)}
        <tr>
          <td>{row.type}</td>
          <td>
            <Badge
              tone={ledgerDirection(row) === "in" ? "ok" : "neutral"}
              text={ledgerDirection(row)}
            />
          </td>
          <td>{money(row.amount)}</td>
          <td>
            {#if row.fromUserId}
              <code>{row.fromUserId}</code>
            {:else}
              —
            {/if}
          </td>
          <td>
            {#if row.toUserId}
              <code>{row.toUserId}</code>
            {:else}
              —
            {/if}
          </td>
          <td>{row.description ?? "—"}</td>
          <td>{formatDate(row.createdAt)}</td>
        </tr>
      {/each}
    </Table>
  {/if}
</Panel>

<Panel>
  <h3>Adjust a balance</h3>
  <p class="muted">
    The bot applies the change, writes a ledger entry, and records the operation
    so a retry cannot move money twice.
  </p>
  <form method="POST" action="?/adjust">
    <input type="hidden" name="_csrf" value={data.csrfToken ?? ""} />
    <input type="hidden" name="operationId" value={data.operationId} />
    <div class="form-grid">
      <Field
        label="Member ID"
        for="economy-target"
        hint="The Discord user ID of a member in this server."
        required
      >
        <input
          id="economy-target"
          name="targetId"
          type="text"
          inputmode="numeric"
          pattern={SnowflakePatternSource}
          required
        />
      </Field>
      <Field label="Action" for="economy-action">
        <select id="economy-action" name="action">
          <option value="add">Add</option>
          <option value="remove">Remove</option>
          <option value="set">Set</option>
        </select>
      </Field>
      <Field
        label="Amount"
        for="economy-amount"
        hint="Whole currency units, no decimals or separators."
        required
      >
        <input
          id="economy-amount"
          name="amount"
          type="text"
          inputmode="numeric"
          pattern={"[0-9]{1,19}"}
          required
        />
      </Field>
      <Field
        label="Reason"
        for="economy-reason"
        hint="Stored in the ledger and the dashboard audit log."
        required
      >
        <input
          id="economy-reason"
          name="reason"
          type="text"
          maxlength="200"
          required
        />
      </Field>
      <Field
        label="I understand this changes a member's balance immediately"
        check
        full
      >
        <input id="economy-confirm" name="confirm" type="checkbox" required />
      </Field>
    </div>
    <div class="actions actions-spaced">
      <Button type="submit">Apply adjustment</Button>
    </div>
  </form>
</Panel>
