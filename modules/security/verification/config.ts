import { z } from "zod";
import { isHttpUrl } from "./token.js";

export const VerificationConfigSchema = z.object({
  verifiedRoleId: z.string().nullable().default(null),
  pendingRoleId: z.string().nullable().default(null),
  verificationChannelId: z.string().nullable().default(null),
  timeoutMinutes: z.number().int().min(1).max(1440).default(10),
  kickOnTimeout: z.boolean().default(false),
  mode: z.enum(["emoji", "none", "web"]).default("emoji"),
  target: z.enum(["everyone", "suspicious"]).default("everyone"),
  webBaseUrl: z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? null : value,
    z
      .string()
      .trim()
      .refine(isHttpUrl, {
        message:
          "webBaseUrl must be an https URL (or http://localhost / http://127.0.0.1)",
      })
      .nullable()
      .default(null),
  ),
});

export type VerificationConfig = z.infer<typeof VerificationConfigSchema>;
