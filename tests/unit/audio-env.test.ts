import { describe, expect, it } from "vitest";
import {
  isMusicEnabled,
  resolveAudioEnv,
} from "../../packages/audio/src/env.js";

describe("audio environment configuration", () => {
  it("defaults LUMI_MUSIC_ENABLED to false and AUDIO_ENGINE to nodelink", () => {
    expect(isMusicEnabled({})).toBe(false);
    expect(resolveAudioEnv({})).toEqual({
      enabled: false,
      engine: "nodelink",
      managed: false,
      host: "127.0.0.1",
      port: 2333,
      password: "youshallnotpass",
      secure: false,
      nodelinkCluster: false,
      nodes: [
        {
          name: "primary-node",
          host: "127.0.0.1",
          port: 2333,
          password: "youshallnotpass",
          secure: false,
        },
      ],
    });
  });

  it("enables music and selects lavalink when explicitly configured", () => {
    const cfg = resolveAudioEnv({
      LUMI_MUSIC_ENABLED: "true",
      AUDIO_ENGINE: "lavalink",
      AUTO_START_LOCAL_AUDIO_SERVER: "1",
      LAVALINK_HOST: "10.0.0.5",
      LAVALINK_PORT: "2444",
      LAVALINK_PASSWORD: "secret",
      LAVALINK_SECURE: "true",
      NODELINK_CLUSTER: "true",
    });

    expect(cfg).toEqual({
      enabled: true,
      engine: "lavalink",
      managed: true,
      host: "10.0.0.5",
      port: 2444,
      password: "secret",
      secure: true,
      nodelinkCluster: true,
      nodes: [
        {
          name: "primary-node",
          host: "10.0.0.5",
          port: 2444,
          password: "secret",
          secure: true,
        },
      ],
    });
  });

  it("parses multiple external nodes from AUDIO_NODES", () => {
    const cfg = resolveAudioEnv({
      LAVALINK_PASSWORD: "fallback-pass",
      AUDIO_NODES: "us-1@10.0.0.1:2333:pass1:false,eu-1@10.0.0.2:2444::true",
    });

    expect(cfg.nodes).toEqual([
      {
        name: "us-1",
        host: "10.0.0.1",
        port: 2333,
        password: "pass1",
        secure: false,
      },
      {
        name: "eu-1",
        host: "10.0.0.2",
        port: 2444,
        password: "fallback-pass",
        secure: true,
      },
    ]);
  });

  it("falls back to nodelink for unknown engine values", () => {
    expect(resolveAudioEnv({ AUDIO_ENGINE: "unknown" }).engine).toBe(
      "nodelink",
    );
  });
});
