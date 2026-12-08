<script lang="ts">
  import { enhance } from "$app/forms";
  import type { SubmitFunction } from "$app/forms";
  import ConfirmForm from "#lib/components/ConfirmForm.svelte";
  import Badge from "#lib/components/ui/Badge.svelte";
  import Button from "#lib/components/ui/Button.svelte";
  import EmptyState from "#lib/components/ui/EmptyState.svelte";
  import Field from "#lib/components/ui/Field.svelte";
  import Notice from "#lib/components/ui/Notice.svelte";
  import Panel from "#lib/components/ui/Panel.svelte";
  import Skeleton from "#lib/components/ui/Skeleton.svelte";

  let { data, form } = $props();

  const stats = $derived(data.stats);
  const currentTrack = $derived(stats?.currentTrack ?? null);
  const isPlaying = $derived(stats?.state === "playing");
  const isPaused = $derived(stats?.state === "paused");

  let pending = $state<Record<string, boolean>>({});

  function pendingSubmit(key: string): SubmitFunction {
    return () => {
      pending[key] = true;
      return async ({ update }) => {
        pending[key] = false;
        await update();
      };
    };
  }

  function formatTime(ms: number): string {
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${sec.toString().padStart(2, "0")}`;
  }

  const progressPercent = $derived.by(() => {
    if (!currentTrack || currentTrack.durationMs <= 0) return 0;
    const pos = stats?.positionMs ?? 0;
    return Math.min(100, Math.round((pos / currentTrack.durationMs) * 100));
  });

  const stateLabel = $derived(
    isPlaying ? "Playing" : isPaused ? "Paused" : "Stopped",
  );
</script>

<svelte:head>
  <title>Music · Lumi dashboard</title>
</svelte:head>

<h2>Music</h2>
<p class="muted">
  Playback and queue for the voice channel the bot is in. Playback also works
  from Discord with /play.
</p>

{#if data.rpcError}
  <Notice tone="error" live="status" title="Audio engine unreachable">
    The bot did not answer the audio request. Reload this page after the bot
    reconnects.
  </Notice>
{/if}

{#if form?.error}
  <Notice tone="error" live="assert">{form.error}</Notice>
{:else if form?.success}
  <Notice tone="success" live="status">Command sent to the player.</Notice>
{/if}

<p class="sr-only" aria-live="polite">
  {currentTrack ? `Now playing ${currentTrack.title}` : "Nothing playing"}
</p>

<div class="music-layout">
  <div class="player-column">
    <Panel>
      {#if currentTrack}
        <div class="deck-hero">
          <div class="artwork">
            {#if currentTrack.artworkUrl}
              <img
                src={currentTrack.artworkUrl}
                alt=""
                class="album-art"
                width="120"
                height="120"
              />
            {:else}
              <div class="album-art placeholder" aria-hidden="true"></div>
            {/if}
            <span class="state-badge">
              <Badge
                tone={isPlaying ? "ok" : isPaused ? "warn" : "neutral"}
                text={stateLabel}
              />
            </span>
          </div>

          <div class="track-meta">
            <h3>{currentTrack.title}</h3>
            <p class="muted">{currentTrack.author}</p>
            <p class="hint">Requested by @{currentTrack.requesterTag}</p>
          </div>
        </div>

        <div class="progress">
          <div
            class="progress-bar"
            role="progressbar"
            aria-label="Track progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent}
          >
            <div class="progress-fill" style="width: {progressPercent}%"></div>
          </div>
          <div class="progress-times">
            <span>{formatTime(stats?.positionMs ?? 0)}</span>
            <span>{formatTime(currentTrack.durationMs)}</span>
          </div>
        </div>

        <div class="transport">
          <form
            method="POST"
            action="?/shuffle"
            use:enhance={pendingSubmit("shuffle")}
          >
            <Button
              variant="secondary"
              size="sm"
              type="submit"
              loading={pending.shuffle}
            >
              Shuffle
            </Button>
          </form>

          {#if isPlaying}
            <form
              method="POST"
              action="?/pause"
              use:enhance={pendingSubmit("pause")}
            >
              <Button
                size="sm"
                type="submit"
                loading={pending.pause}
                label="Pause playback"
              >
                Pause
              </Button>
            </form>
          {:else}
            <form
              method="POST"
              action="?/resume"
              use:enhance={pendingSubmit("resume")}
            >
              <Button
                size="sm"
                type="submit"
                loading={pending.resume}
                label="Resume playback"
              >
                Resume
              </Button>
            </form>
          {/if}

          <form
            method="POST"
            action="?/skip"
            use:enhance={pendingSubmit("skip")}
          >
            <Button
              variant="secondary"
              size="sm"
              type="submit"
              loading={pending.skip}
              label="Skip to the next track"
            >
              Skip
            </Button>
          </form>

          <form
            method="POST"
            action="?/stop"
            use:enhance={pendingSubmit("stop")}
          >
            <Button
              variant="danger"
              size="sm"
              type="submit"
              loading={pending.stop}
              label="Stop playback and clear the queue"
            >
              Stop
            </Button>
          </form>

          <form
            method="POST"
            action="?/loop"
            use:enhance={pendingSubmit("loop")}
          >
            <input
              type="hidden"
              name="loopMode"
              value={stats?.loopMode === "off"
                ? "track"
                : stats?.loopMode === "track"
                  ? "queue"
                  : "off"}
            />
            <Button
              variant="ghost"
              size="sm"
              type="submit"
              loading={pending.loop}
              label="Loop mode: {stats?.loopMode ?? 'off'}. Change loop mode."
            >
              Loop: {stats?.loopMode ?? "off"}
            </Button>
          </form>
        </div>

        <div class="volume">
          <form
            method="POST"
            action="?/volume"
            use:enhance={pendingSubmit("volume")}
          >
            <Field
              label="Volume ({stats?.volume ?? 100}%)"
              for="volume"
              hint="Changes are applied immediately."
            >
              <input
                id="volume"
                type="range"
                name="volume"
                min="0"
                max="100"
                value={stats?.volume ?? 100}
                onchange={(event) => event.currentTarget.form?.requestSubmit()}
              />
            </Field>
          </form>
        </div>
      {:else}
        <EmptyState
          title="Nothing playing"
          description="Join a voice channel and use /play in Discord, or add a track below."
        />
      {/if}
    </Panel>

    <Panel>
      <h3>Add to queue</h3>
      <p class="muted">
        Paste a YouTube, Spotify or SoundCloud link, or search for a title.
      </p>
      <form method="POST" action="?/play" use:enhance={pendingSubmit("play")}>
        <Field
          label="Track or URL"
          for="queue-query"
          hint="A link or a search phrase."
          required
        >
          <input
            id="queue-query"
            type="text"
            name="query"
            placeholder="Daft Punk - Get Lucky"
            required
          />
        </Field>
        <div class="actions actions-spaced">
          <Button type="submit" loading={pending.play}>Add to queue</Button>
        </div>
      </form>
      {#if pending.play}
        <Skeleton rows={2} label="Adding track to the queue" />
      {/if}
    </Panel>
  </div>

  <Panel>
    <div class="queue-header">
      <div>
        <h3>Up next ({stats?.tracks?.length ?? 0})</h3>
        <p class="muted">
          Total remaining duration: {formatTime(stats?.totalDurationMs ?? 0)}
        </p>
      </div>
      {#if stats && stats.tracks.length > 0}
        <ConfirmForm
          action="?/clear"
          csrfToken={data.csrfToken ?? ""}
          buttonLabel="Clear queue"
          confirmLabel="Clear queue"
          message="Remove all {stats.tracks.length} tracks from the queue?"
          small
        />
      {/if}
    </div>

    {#if pending.clear}
      <Skeleton rows={4} label="Clearing the queue" />
    {:else if !stats || stats.tracks.length === 0}
      <EmptyState
        title="Queue is empty"
        description="Add a track above, or use /play in Discord."
      />
    {:else}
      <ul class="queue">
        {#each stats.tracks as track, index (track.id)}
          <li class="queue-item">
            <span class="queue-num">#{index + 1}</span>
            {#if track.artworkUrl}
              <img src={track.artworkUrl} alt="" class="queue-art" />
            {/if}
            <span class="queue-meta">
              <span class="queue-title">{track.title}</span>
              <span class="hint">
                {track.author} · {formatTime(track.durationMs)}
              </span>
            </span>
            <span class="queue-actions">
              <form
                method="POST"
                action="?/skipto"
                use:enhance={pendingSubmit(`jump-${track.id}`)}
              >
                <input type="hidden" name="position" value={index + 1} />
                <Button
                  variant="secondary"
                  size="sm"
                  type="submit"
                  loading={pending[`jump-${track.id}`]}
                  label="Play {track.title} now"
                >
                  Play now
                </Button>
              </form>
              <form
                method="POST"
                action="?/remove"
                use:enhance={pendingSubmit(`remove-${track.id}`)}
              >
                <input type="hidden" name="position" value={index} />
                <Button
                  variant="danger"
                  size="sm"
                  type="submit"
                  loading={pending[`remove-${track.id}`]}
                  label="Remove {track.title} from the queue"
                >
                  <span aria-hidden="true">×</span>
                </Button>
              </form>
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </Panel>
</div>

<style>
  .music-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--space-5);
    align-items: start;
  }

  @media (max-width: 900px) {
    .music-layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .player-column {
    min-width: 0;
  }

  .deck-hero {
    display: flex;
    gap: var(--space-4);
    margin-bottom: var(--space-4);
  }

  .artwork {
    position: relative;
    width: 120px;
    height: 120px;
    flex-shrink: 0;
  }

  .album-art {
    width: 100%;
    height: 100%;
    border-radius: var(--radius-md);
    object-fit: cover;
    background: var(--color-surface-alt);
  }

  .album-art.placeholder {
    display: block;
  }

  .state-badge {
    position: absolute;
    bottom: calc(-1 * var(--space-2));
    left: 50%;
    transform: translateX(-50%);
  }

  .track-meta {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
  }

  .track-meta h3 {
    margin-bottom: var(--space-1);
    font-size: var(--text-lg);
    overflow-wrap: anywhere;
  }

  .track-meta p {
    margin: 0 0 var(--space-1);
  }

  .progress {
    margin-bottom: var(--space-4);
  }

  .progress-bar {
    width: 100%;
    height: var(--space-1);
    background: var(--color-surface-alt);
    border-radius: var(--radius-pill);
    overflow: hidden;
    margin-bottom: var(--space-1);
  }

  .progress-fill {
    height: 100%;
    background: var(--color-accent);
    transition: width var(--motion-base) var(--ease);
  }

  .progress-times {
    display: flex;
    justify-content: space-between;
    font-size: var(--text-xs);
    color: var(--color-muted);
    font-variant-numeric: tabular-nums;
  }

  .transport {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: var(--space-4);
  }

  .volume {
    padding-top: var(--space-3);
    border-top: 1px solid var(--color-line);
  }

  .queue-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--space-3);
    margin-bottom: var(--space-3);
    padding-bottom: var(--space-3);
    border-bottom: 1px solid var(--color-line);
  }

  .queue-header h3 {
    margin-bottom: var(--space-1);
  }

  .queue-header p {
    margin: 0;
  }

  .queue {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 550px;
    overflow-y: auto;
  }

  .queue-item {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2);
    border-radius: var(--radius-sm);
    background: var(--color-surface-alt);
  }

  .queue-num {
    font-size: var(--text-xs);
    color: var(--color-muted);
    font-weight: var(--weight-medium);
    width: var(--space-5);
    text-align: center;
    flex-shrink: 0;
  }

  .queue-art {
    width: 38px;
    height: 38px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    flex-shrink: 0;
  }

  .queue-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .queue-title {
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .queue-actions {
    display: flex;
    gap: var(--space-1);
    flex-shrink: 0;
  }

  @media (max-width: 640px) {
    .queue-item {
      flex-wrap: wrap;
    }

    .queue-meta {
      flex-basis: 60%;
    }
  }
</style>
