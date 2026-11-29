<script lang="ts">
  import { enhance } from "$app/forms";
  import type { PageData } from "./$types";

  let { data } = $props();

  let stats = $derived(data.stats);
  let currentTrack = $derived(stats?.currentTrack ?? null);
  let isPlaying = $derived(stats?.state === "playing");
  let isPaused = $derived(stats?.state === "paused");

  function formatTime(ms: number): string {
    const totalSec = Math.floor(ms / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${sec.toString().padStart(2, "0")}`;
  }

  let progressPercent = $derived.by(() => {
    if (!currentTrack || currentTrack.durationMs <= 0) return 0;
    const pos = stats?.positionMs ?? 0;
    return Math.min(100, Math.round((pos / currentTrack.durationMs) * 100));
  });
</script>

<svelte:head>
  <title>Music Player · Lumi Dashboard</title>
</svelte:head>

<div class="header-group" style="margin-bottom:1.5rem">
  <h2>Music Player</h2>
  <p class="muted">
    Real-time playback controls, interactive queue management, and song search.
  </p>
</div>

{#if data.rpcError}
  <div class="panel" style="border-color:var(--danger);margin-bottom:1.5rem">
    <strong style="color:var(--danger)">Bot Connection Notice</strong>
    <p class="muted" style="margin:0.25rem 0 0">
      Could not query the bot audio engine: {data.rpcError}. Ensure the Lumi bot
      process is running.
    </p>
  </div>
{/if}

<div class="music-layout">
  <!-- Left Column: Player Deck & Add to Queue -->
  <div class="player-column">
    <div class="panel deck-panel">
      {#if currentTrack}
        <div class="deck-hero">
          <div class="artwork-wrapper">
            {#if currentTrack.artworkUrl}
              <img
                src={currentTrack.artworkUrl}
                alt={currentTrack.title}
                class="album-art"
              />
            {:else}
              <div class="album-art placeholder">🎵</div>
            {/if}
            <span
              class="badge status-badge {isPlaying
                ? 'ok'
                : isPaused
                  ? 'warn'
                  : ''}"
            >
              {stats?.state?.toUpperCase()}
            </span>
          </div>

          <div class="track-meta">
            <h3 class="track-title" title={currentTrack.title}>
              {currentTrack.title}
            </h3>
            <p class="track-author">{currentTrack.author}</p>
            <p class="track-requester muted">
              Requested by <span class="tag">@{currentTrack.requesterTag}</span>
            </p>
          </div>
        </div>

        <!-- Progress Bar -->
        <div class="progress-section">
          <div class="progress-bar-bg">
            <div
              class="progress-bar-fill"
              style="width: {progressPercent}%"
            ></div>
          </div>
          <div class="progress-timestamps">
            <span>{formatTime(stats?.positionMs ?? 0)}</span>
            <span>{formatTime(currentTrack.durationMs)}</span>
          </div>
        </div>

        <!-- Controls Row -->
        <div class="transport-controls">
          <form method="POST" action="?/shuffle" use:enhance>
            <button type="submit" class="btn-icon" title="Shuffle Queue">
              🔀
            </button>
          </form>

          {#if isPlaying}
            <form method="POST" action="?/pause" use:enhance>
              <button type="submit" class="btn-primary-action" title="Pause">
                ⏸ Pause
              </button>
            </form>
          {:else}
            <form method="POST" action="?/resume" use:enhance>
              <button type="submit" class="btn-primary-action" title="Resume">
                ▶ Resume
              </button>
            </form>
          {/if}

          <form method="POST" action="?/skip" use:enhance>
            <button type="submit" class="btn-icon" title="Skip Track">⏭</button>
          </form>

          <form method="POST" action="?/stop" use:enhance>
            <button
              type="submit"
              class="btn-icon btn-danger"
              title="Stop Playback"
            >
              ⏹
            </button>
          </form>

          <!-- Loop Mode Form -->
          <form method="POST" action="?/loop" use:enhance class="loop-form">
            <input
              type="hidden"
              name="loopMode"
              value={stats?.loopMode === "off"
                ? "track"
                : stats?.loopMode === "track"
                  ? "queue"
                  : "off"}
            />
            <button
              type="submit"
              class="btn-icon {stats?.loopMode !== 'off' ? 'active-loop' : ''}"
              title="Loop: {stats?.loopMode}"
            >
              🔁 <small>{stats?.loopMode ?? "off"}</small>
            </button>
          </form>
        </div>

        <!-- Volume Row -->
        <div class="volume-row">
          <span class="muted">🔊 Volume</span>
          <form method="POST" action="?/volume" use:enhance class="volume-form">
            <input
              type="range"
              name="volume"
              min="0"
              max="100"
              value={stats?.volume ?? 100}
              onchange={(e) => e.currentTarget.form?.requestSubmit()}
              class="slider"
            />
            <span class="vol-label">{stats?.volume ?? 100}%</span>
          </form>
        </div>
      {:else}
        <div class="empty-deck">
          <div class="empty-icon">🎧</div>
          <h3>No Audio Playing</h3>
          <p class="muted">
            The voice channel is currently idle. Search a song below or join a
            voice channel and use <code>/play</code> in Discord.
          </p>
        </div>
      {/if}
    </div>

    <!-- Search / Enqueue Card -->
    <div class="panel enqueue-panel">
      <h3>Add to Queue</h3>
      <p class="muted" style="margin-bottom:0.75rem">
        Enter a YouTube, Spotify, or SoundCloud URL or search for track titles.
      </p>
      <form method="POST" action="?/play" use:enhance class="enqueue-form">
        <input
          type="text"
          name="query"
          placeholder="e.g. Daft Punk - Get Lucky or YouTube URL"
          required
          class="input"
        />
        <button type="submit" class="btn-submit"> Enqueue Track </button>
      </form>
    </div>
  </div>

  <!-- Right Column: Queue Listing -->
  <div class="queue-column">
    <div class="panel queue-panel">
      <div class="queue-header">
        <div>
          <h3>Up Next ({stats?.tracks?.length ?? 0})</h3>
          <p class="muted" style="margin:0">
            Total remaining duration: {formatTime(stats?.totalDurationMs ?? 0)}
          </p>
        </div>
        {#if stats && stats.tracks.length > 0}
          <form method="POST" action="?/clear" use:enhance>
            <button type="submit" class="btn-secondary btn-sm">
              Clear Queue
            </button>
          </form>
        {/if}
      </div>

      {#if !stats || stats.tracks.length === 0}
        <div class="empty-queue muted">
          <p>No tracks queued up.</p>
        </div>
      {:else}
        <div class="track-list">
          {#each stats.tracks as track, i (track.id)}
            <div class="queue-item">
              <span class="queue-num">#{i + 1}</span>
              {#if track.artworkUrl}
                <img src={track.artworkUrl} alt="" class="queue-art" />
              {/if}
              <div class="queue-item-meta">
                <span class="queue-item-title" title={track.title}>
                  {track.title}
                </span>
                <span class="queue-item-author muted">
                  {track.author} · {formatTime(track.durationMs)}
                </span>
              </div>

              <div class="queue-item-actions">
                <!-- Skip directly to this track -->
                <form method="POST" action="?/skipto" use:enhance>
                  <input type="hidden" name="position" value={i + 1} />
                  <button type="submit" class="btn-micro" title="Jump to song">
                    ▶ Jump
                  </button>
                </form>

                <!-- Remove this track -->
                <form method="POST" action="?/remove" use:enhance>
                  <input type="hidden" name="position" value={i} />
                  <button
                    type="submit"
                    class="btn-micro btn-danger"
                    title="Remove"
                  >
                    ✕
                  </button>
                </form>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .music-layout {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1.5rem;
    align-items: start;
  }

  @media (max-width: 900px) {
    .music-layout {
      grid-template-columns: 1fr;
    }
  }

  .deck-panel {
    padding: 1.5rem;
    margin-bottom: 1.5rem;
  }

  .deck-hero {
    display: flex;
    gap: 1.25rem;
    margin-bottom: 1.5rem;
  }

  .artwork-wrapper {
    position: relative;
    width: 120px;
    height: 120px;
    flex-shrink: 0;
  }

  .album-art {
    width: 100%;
    height: 100%;
    border-radius: var(--radius);
    object-fit: cover;
    box-shadow: var(--shadow);
  }

  .album-art.placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--surface-2);
    font-size: 2.5rem;
  }

  .status-badge {
    position: absolute;
    bottom: -6px;
    left: 50%;
    transform: translateX(-50%);
    font-size: 0.65rem;
    letter-spacing: 0.05em;
    font-weight: 700;
    padding: 0.15rem 0.4rem;
    border-radius: 999px;
  }

  .track-meta {
    display: flex;
    flex-direction: column;
    justify-content: center;
    overflow: hidden;
  }

  .track-title {
    margin: 0 0 0.25rem;
    font-size: 1.3rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .track-author {
    margin: 0 0 0.5rem;
    color: var(--muted);
    font-weight: 500;
  }

  .track-requester {
    font-size: 0.85rem;
    margin: 0;
  }

  .tag {
    font-family: monospace;
    background: var(--surface-2);
    padding: 0.1rem 0.3rem;
    border-radius: 4px;
  }

  .progress-section {
    margin-bottom: 1.5rem;
  }

  .progress-bar-bg {
    width: 100%;
    height: 6px;
    background: var(--surface-2);
    border-radius: 3px;
    overflow: hidden;
    margin-bottom: 0.35rem;
  }

  .progress-bar-fill {
    height: 100%;
    background: var(--accent);
    border-radius: 3px;
    transition: width 0.3s ease;
  }

  .progress-timestamps {
    display: flex;
    justify-content: space-between;
    font-size: 0.75rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .transport-controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.75rem;
    margin-bottom: 1.25rem;
  }

  .btn-icon {
    background: var(--surface-2);
    border: 1px solid var(--line);
    color: var(--ink);
    border-radius: 8px;
    padding: 0.5rem 0.75rem;
    cursor: pointer;
    font-size: 1rem;
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .btn-icon:hover {
    border-color: var(--accent);
  }

  .btn-primary-action {
    background: var(--accent);
    color: var(--accent-ink);
    border: none;
    border-radius: 8px;
    padding: 0.55rem 1.25rem;
    font-weight: 600;
    cursor: pointer;
  }

  .btn-danger:hover {
    border-color: var(--danger);
    color: var(--danger);
  }

  .active-loop {
    border-color: var(--accent);
    color: var(--accent);
  }

  .volume-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 1rem;
    border-top: 1px solid var(--line);
  }

  .volume-form {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .slider {
    cursor: pointer;
    accent-color: var(--accent);
  }

  .vol-label {
    font-size: 0.85rem;
    color: var(--muted);
    width: 40px;
    text-align: right;
  }

  .empty-deck {
    text-align: center;
    padding: 2.5rem 1rem;
  }

  .empty-icon {
    font-size: 3rem;
    margin-bottom: 0.5rem;
  }

  .enqueue-panel {
    padding: 1.25rem;
  }

  .enqueue-form {
    display: flex;
    gap: 0.5rem;
  }

  .input {
    flex: 1;
    padding: 0.55rem 0.75rem;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
  }

  .btn-submit {
    background: var(--accent);
    color: var(--accent-ink);
    border: none;
    border-radius: 6px;
    padding: 0.55rem 1rem;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .queue-panel {
    padding: 1.5rem;
  }

  .queue-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 1rem;
    padding-bottom: 0.75rem;
    border-bottom: 1px solid var(--line);
  }

  .track-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    max-height: 550px;
    overflow-y: auto;
  }

  .queue-item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem;
    border-radius: 6px;
    background: var(--surface-2);
  }

  .queue-num {
    font-size: 0.8rem;
    color: var(--muted);
    font-weight: 600;
    width: 24px;
    text-align: center;
  }

  .queue-art {
    width: 38px;
    height: 38px;
    border-radius: 4px;
    object-fit: cover;
  }

  .queue-item-meta {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .queue-item-title {
    font-size: 0.9rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .queue-item-author {
    font-size: 0.75rem;
  }

  .queue-item-actions {
    display: flex;
    gap: 0.35rem;
  }

  .btn-micro {
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--ink);
    border-radius: 4px;
    padding: 0.2rem 0.4rem;
    font-size: 0.75rem;
    cursor: pointer;
  }

  .btn-micro:hover {
    border-color: var(--accent);
  }

  .btn-micro.btn-danger:hover {
    border-color: var(--danger);
    color: var(--danger);
  }

  .btn-sm {
    padding: 0.3rem 0.6rem;
    font-size: 0.8rem;
  }

  .empty-queue {
    text-align: center;
    padding: 2rem;
  }
</style>
