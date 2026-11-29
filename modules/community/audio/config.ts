import { z } from "zod";

export const AudioConfigSchema = z.object({
  defaultVolume: z.number().int().min(0).max(100).default(100),
  maxQueueLength: z.number().int().min(5).max(500).default(250),
  djRoleId: z.string().optional(),
  autoDisconnectDelaySec: z.number().int().min(10).max(1800).default(180),
  defaultLoopMode: z.enum(["off", "track", "queue"]).default("off"),
  autoplay: z.boolean().default(false),
  activeFilter: z.string().default("none"),
});

export type AudioConfig = z.infer<typeof AudioConfigSchema>;

export const DefaultAudioConfig: AudioConfig = {
  defaultVolume: 100,
  maxQueueLength: 250,
  autoDisconnectDelaySec: 180,
  defaultLoopMode: "off",
  autoplay: false,
  activeFilter: "none",
};
