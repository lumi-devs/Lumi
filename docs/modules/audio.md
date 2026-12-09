---
description: "Run Lumi Music and Audio: audio node setup, playback and queue commands, voice access rules, filters, lyrics, saved tracks, and settings."
---

# Music and audio

The Music and Audio module plays audio in Discord voice channels. It provides queue controls,
filters, lyrics, saved tracks, and a button-driven player card, and it connects to either the built-in
NodeLink engine or an external Lavalink node.

## Audio node requirements

The module needs a reachable audio node. `AUDIO_ENGINE` selects `nodelink` (the default, JavaScript
native) or `lavalink`. The primary node is read from `LAVALINK_HOST`, `LAVALINK_PORT`,
`LAVALINK_PASSWORD`, and `LAVALINK_SECURE`.

Set `AUTO_START_LOCAL_AUDIO_SERVER=true` to let Lumi download and manage a local server process. Leave
it false when you run your own node. `AUDIO_NODES` adds external nodes as a comma-separated list of
`name@host:port:password:secure` entries, for example `us-1@10.0.0.1:2333:secret:false`. When it is
set, Lumi connects to those nodes instead of the single `LAVALINK_*` node; a managed local server is
still added first. The authenticated RPC `/healthz` reports an `audio` check with the engine name, and
that check stays unhealthy until a node is connected.

A local NodeLink server uses about 156 MB; `NODELINK_CLUSTER=true` enables multi-worker clustering and
uses about 513 MB. In a sharded deployment, point every replica at the same external nodes and leave
`AUTO_START_LOCAL_AUDIO_SERVER=false`, so four processes do not compete for one local port.

## Audio commands

| Group       | Commands                                                             |
| :---------- | :------------------------------------------------------------------- |
| Playback    | `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/previous`, `/seek` |
| Queue       | `/queue`, `/shuffle`, `/clearqueue`, `/skipto`, `/move`, `/remove`   |
| Modes       | `/loop`, `/autoplay`, `/volume`, `/filter`                           |
| Library     | `/save`, `/saved`, `/history`                                        |
| Information | `/nowplaying`, `/lyrics`                                             |

`/play` accepts a title, artist, or URL. `/saved` lists the caller's saved tracks and can enqueue all
of them. `/history` shows recently played tracks in the server. `/lyrics` searches by the current
track or by a query you pass.

## Voice and control access

The member must be in a voice channel, and when the bot is already connected the member must be in
the bot's channel. A member who fails either check gets an ephemeral explanation instead of a silent
failure.

Administrators and members with Manage Server always control playback. When permit enforcement is on,
other members need the `audio.control` permit. When permit enforcement is off, anyone in the bot's
voice channel can control playback. The old per-server DJ role no longer exists and has no effect.

## Audio filters

`/filter preset:<name>` applies a real-time DSP preset. The presets are `clear` (reset), three
bassboost levels, `nightcore`, `vaporwave`, `eightD`, `tremolo`, `vibrato`, `karaoke`, `pop`, `soft`,
and `treble`.

The filter is applied to the live player and shown on the player card. Applying
`clear` removes every filter.

## Audio configuration

| Key                      | Default | Meaning                                              |
| :----------------------- | :------ | :--------------------------------------------------- |
| `defaultVolume`          | 100     | Starting volume percentage (0–100)                   |
| `maxQueueLength`         | 250     | Maximum upcoming tracks (5–500)                      |
| `autoDisconnectDelaySec` | 180     | Seconds in an empty channel before leaving (10–1800) |
| `autoplay`               | false   | Saved recommendation-autoplay state                  |

The settings card exposes volume, queue length, and the auto-disconnect delay. Autoplay is written
by `/autoplay` and persists across restarts.

## Audio dashboard

The dashboard Music page shows the current player state and queue, and can play, pause, resume, skip,
stop, change volume, and add a track to the queue. Dashboard access requires Manage Server, so these
controls are limited to server managers rather than ordinary listeners.

Playback actions go through the bot's RPC route. The bot still refuses a play request when it is not
connected to a voice channel, because the dashboard has no voice state to join.
