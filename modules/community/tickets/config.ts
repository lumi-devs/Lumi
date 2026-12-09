import type { ModuleServices } from "@lumi/module-kit";
import { asIdList, isSnowflake } from "@lumi/module-kit";
import { z } from "zod";
import {
  AssignmentModes,
  Priorities,
  type Priority,
  TicketsConfigKey,
  TicketsModuleName,
} from "./constants.js";

const TicketQuestionBaseSchema = z.object({
  label: z.string().trim().min(1).max(45),
  placeholder: z.string().trim().max(100).optional(),
  required: z.boolean().default(false),
});

export const TicketMenuOptionSchema = z.object({
  label: z.string().trim().min(1).max(100),
  description: z.string().trim().max(100).optional(),
  value: z.string().trim().max(100).optional(),
});

export const TicketTextQuestionSchema = TicketQuestionBaseSchema.extend({
  type: z.literal("text"),
  style: z.enum(["short", "long"]).default("short"),
  maxLength: z.number().int().min(1).max(1024).optional(),
});

export const TicketMenuQuestionSchema = TicketQuestionBaseSchema.extend({
  type: z.literal("menu"),
  minValues: z.number().int().min(1).max(25).default(1),
  maxValues: z.number().int().min(1).max(25).default(1),
  options: z.array(TicketMenuOptionSchema).min(1).max(25),
}).superRefine((question, ctx) => {
  if (question.maxValues < question.minValues) {
    ctx.addIssue({
      code: "custom",
      path: ["maxValues"],
      message: "maxValues must be greater than or equal to minValues.",
    });
  }
});

export const TicketQuestionSchema = z.union([
  TicketMenuQuestionSchema,
  TicketTextQuestionSchema,
]);

export type TicketMenuQuestion = z.infer<typeof TicketMenuQuestionSchema>;
export type TicketTextQuestion = z.infer<typeof TicketTextQuestionSchema>;
export type TicketQuestion = z.infer<typeof TicketQuestionSchema>;

export const TicketQuestionsSchema = z
  .array(TicketQuestionSchema)
  .max(5)
  .default([]);

export const SlaTargetSchema = z.object({
  firstResponseMinutes: z.number().int().min(0).max(525600).default(240),
  resolutionMinutes: z.number().int().min(0).max(525600).default(1440),
});

export type SlaTarget = z.infer<typeof SlaTargetSchema>;

export const DefaultSlaTargets: Record<Priority, SlaTarget> = {
  low: { firstResponseMinutes: 480, resolutionMinutes: 2880 },
  normal: { firstResponseMinutes: 240, resolutionMinutes: 1440 },
  high: { firstResponseMinutes: 60, resolutionMinutes: 480 },
  urgent: { firstResponseMinutes: 15, resolutionMinutes: 120 },
};

export const TicketsConfigSchema = z.object({
  transcriptChannelId: z.string().nullable().default(null),
  staffRoleIds: z.array(z.string()).default([]),
  autoCloseEnabled: z.boolean().default(true),
  autoCloseMinutes: z.number().int().min(5).max(525600).default(1440),
  autoCloseWarningMinutes: z.number().int().min(0).max(525600).default(60),
  feedbackEnabled: z.boolean().default(true),
  maxOpenPerUser: z.number().int().min(1).max(25).default(3),
  mentionStaffOnOpen: z.boolean().default(true),
  autoTagEnabled: z.boolean().default(true),
  retentionDays: z.number().int().min(0).max(3650).default(0),
  slaEnabled: z.boolean().default(false),
  slaStaffChannelId: z.string().nullable().default(null),
  slaTargets: z
    .partialRecord(z.enum(Priorities), SlaTargetSchema)
    .default(DefaultSlaTargets),
  autoAssignEnabled: z.boolean().default(false),
  autoAssignRoleId: z.string().nullable().default(null),
  autoAssignMode: z.enum(AssignmentModes).default("round-robin"),
  reopenOnUserMessage: z.boolean().default(false),
});

export type TicketsConfig = z.infer<typeof TicketsConfigSchema>;

export const defaultTicketsConfig: TicketsConfig = TicketsConfigSchema.parse(
  {},
);

function normalizeQuestion(question: TicketQuestion): TicketQuestion {
  if (question.type === "menu") {
    return {
      ...question,
      options: question.options.map((option) => ({
        label: option.label.slice(0, 100),
        ...(option.description
          ? { description: option.description.slice(0, 100) }
          : {}),
        ...(option.value ? { value: option.value.slice(0, 100) } : {}),
      })),
      minValues: Math.min(question.minValues, question.options.length),
      maxValues: Math.min(
        Math.max(question.maxValues, question.minValues),
        question.options.length,
      ),
    };
  }
  const maxLength =
    question.style === "long"
      ? Math.min(question.maxLength ?? 1024, 1024)
      : Math.min(question.maxLength ?? 200, 200);
  return { ...question, maxLength };
}

export function normalizeQuestions(value: unknown): TicketQuestion[] {
  const parsed = TicketQuestionsSchema.safeParse(value);
  if (!parsed.success) return [];
  return parsed.data.map(normalizeQuestion);
}

export function parseQuestionsInput(raw: string): TicketQuestion[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'Questions must be a JSON array of text or menu question objects, for example [{"label":"Describe the issue","style":"short"}].',
    );
  }
  const result = TicketQuestionsSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      'Invalid questions JSON. Each question needs a label of 1-45 characters. Text questions accept style, placeholder, required, and maxLength. Menu questions need type "menu" and 1-25 options.',
    );
  }
  return normalizeQuestions(result.data);
}

export function parseIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const ids = raw
    .split(/[\s,]+/)
    .map((value) => value.replace(/[<@&!>]/g, ""))
    .filter((value) => isSnowflake(value));
  return [...new Set(ids)];
}

export async function getTicketsConfig(
  services: ModuleServices,
  guildId: string,
): Promise<TicketsConfig> {
  let stored: unknown;
  try {
    stored = await services.moduleConfig.read(
      guildId,
      TicketsConfigKey,
    );
  } catch (error) {
    services.observability?.logger?.warn?.("tickets config read failed", {
      guildId,
      error,
    });
    stored = undefined;
  }

  const parsed = TicketsConfigSchema.safeParse(stored ?? {});
  if (!parsed.success) {
    services.observability?.logger?.warn?.(
      "tickets config invalid, using defaults",
      { guildId, issues: parsed.error.issues },
    );
    return { ...defaultTicketsConfig };
  }

  const data = parsed.data;
  return {
    ...data,
    transcriptChannelId: isSnowflake(data.transcriptChannelId)
      ? data.transcriptChannelId
      : null,
    staffRoleIds: asIdList(data.staffRoleIds, { unique: true }),
    slaStaffChannelId: isSnowflake(data.slaStaffChannelId)
      ? data.slaStaffChannelId
      : null,
    slaTargets: Object.fromEntries(
      Priorities.map((priority) => [
        priority,
        data.slaTargets[priority] ?? DefaultSlaTargets[priority],
      ]),
    ) as Record<Priority, SlaTarget>,
    autoAssignRoleId: isSnowflake(data.autoAssignRoleId)
      ? data.autoAssignRoleId
      : null,
  };
}

export function resolveSlaTarget(
  config: TicketsConfig,
  priority: string,
): SlaTarget {
  return (
    config.slaTargets[priority as Priority] ??
    DefaultSlaTargets[priority as Priority] ??
    DefaultSlaTargets.normal
  );
}

export function isTicketsModuleEnabled(
  services: ModuleServices,
  guildId: string,
): boolean {
  return services.modules.isEnabled(guildId, TicketsModuleName);
}
