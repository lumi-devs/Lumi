import { describe, expect, it } from "vitest";
import { resolveAudioEnv } from "../../modules/community/audio/lib/env.js";

describe("audio environment configuration", () => {
  it("defaults to primary Lavalink node on localhost:2333", () => {
    expect(resolveAudioEnv({})).toEqual({
      host: "127.0.0.1",
      port: 2333,
      password: "youshallnotpass",
      secure: false,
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

  it("reads explicit Lavalink host, port, password, and TLS settings", () => {
    const cfg = resolveAudioEnv({
      LAVALINK_HOST: "10.0.0.5",
      LAVALINK_PORT: "2444",
      LAVALINK_PASSWORD: "secret",
      LAVALINK_SECURE: "true",
    });

    expect(cfg).toEqual({
      host: "10.0.0.5",
      port: 2444,
      password: "secret",
      secure: true,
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
});
