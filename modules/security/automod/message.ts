import {
  countMentions,
  type ListenerDefinition,
  type ModuleServices,
} from "@lumi/module-kit";
import { cardMessage, makeWarningCard } from "@lumi/ui";
import type { GuildMember, Message } from "discord.js";
import { warnInvalidRegexPatterns } from "../../shared/regex-warnings.js";
import {
  deleteStored,
  getStoredJson,
  incrementWindow,
  LockdownCapability,
  type LockdownCapabilityApi,
  readSecurityBundle,
  securityCard,
  securityKey,
  sendSecurityLog,
} from "../../shared/security.js";
import { durationLabel, windowLabel } from "../../shared/ui-text.js";
import { AutomodConfigSchema } from "./config.js";
import { AutomodModuleName } from "./constants.js";
import {
  applyFilters,
  type FilterSubject,
  selectFilterTimeout,
  selectHeatPunishment,
} from "./detect.js";
import { isAutomodExempt } from "./exemptions.js";
import { heatKey, processUserHeat } from "./heat.js";
import { executeAutomodPunishment } from "./punish.js";

function countMessageMentions(message: Message): number {
  return countMentions(message.mentions) + (message.mentions.everyone ? 1 : 0);
}

export function subjectFromMessage(message: Message): FilterSubject {
  return {
    content: message.content,
    mentions: countMessageMentions(message),
    attachments: message.attachments.size,
  };
}

interface EscalationHint {
  readonly timeoutThreshold: number;
  readonly timeoutMinutes: number;
}

function nextStep(config: EscalationHint): string {
  return config.timeoutThreshold > 0
    ? `A timeout starts at ${config.timeoutThreshold} heat and lasts ${durationLabel(config.timeoutMinutes)}.`
    : "Staff can see this warning in the security log.";
}

async function sendWarningCard(
  message: Message,
  heat: number,
  config: EscalationHint,
  deleted: boolean,
): Promise<void> {
  const payload = cardMessage(
    makeWarningCard("Automod warning", [
      { label: "Heat", value: String(heat) },
      { label: "Next step", value: nextStep(config) },
    ]),
  );
  if (deleted) {
    if ("send" in message.channel) {
      await message.channel.send(payload).catch(() => undefined);
    }
    return;
  }
  await message.reply(payload).catch(() => undefined);
}

async function sendAlert(
  message: Message,
  member: GuildMember,
  reasons: readonly string[],
  config: EscalationHint,
): Promise<void> {
  if (!("send" in message.channel)) return;
  await message.channel
    .send(
      cardMessage(
        makeWarningCard(
          "Automod alert",
          [
            {
              rows: [
                { label: "Member", value: `<@${member.id}>` },
                { label: "Matched", value: reasons.join(", ") },
                { label: "Next step", value: nextStep(config) },
              ],
            },
          ],
          { footer: `Member ID ${member.id}` },
        ),
      ),
    )
    .catch(() => undefined);
}

export const onMessageListener: ListenerDefinition = {
  event: "messageCreate",
  async handler(message: Message, services: ModuleServices) {
    if (!message.inGuild() || message.author.bot) return;
    const guild = message.guild;
    const member = message.member;
    if (!member) return;
    if (!services.modules.isEnabled(guild.id, AutomodModuleName)) return;

    const bundle = await readSecurityBundle(
      services,
      guild.id,
      AutomodModuleName,
      AutomodConfigSchema,
      AutomodModuleName,
    );
    if (!bundle) return;
    const { config, security } = bundle;
    warnInvalidRegexPatterns(
      services,
      "automod",
      guild.id,
      "regexRules",
      config.regexRules,
    );

    const exempt = await isAutomodExempt({
      services,
      guild,
      member,
      security,
      config,
      channelId: message.channelId,
    });
    if (exempt) return;

    const evaluation = applyFilters(subjectFromMessage(message), config);

    const panicState = await getStoredJson<{ until?: number }>(
      services,
      securityKey("panic", guild.id),
    );
    const panicActive = Boolean(
      panicState &&
        typeof panicState.until === "number" &&
        panicState.until > Date.now(),
    );

    const { heat: total, previous } = await processUserHeat(
      services,
      guild.id,
      member.id,
      message.content,
      evaluation.heat,
      panicActive,
      config,
    );

    if (config.lockdownMentionThreshold > 0 && !panicActive) {
      const mentions = countMessageMentions(message);
      if (mentions > 0) {
        const count = await incrementWindow(
          services,
          securityKey("automod", "mentions", guild.id),
          config.lockdownWindowSeconds,
          mentions,
        );
        if (count >= config.lockdownMentionThreshold) {
          const lockdown = services.capabilities?.get<LockdownCapabilityApi>(
            LockdownCapability,
          );
          const engaged = lockdown
            ? await lockdown
                .engage(
                  guild.id,
                  `Mention flood: ${count} mentions in ${config.lockdownWindowSeconds}s`,
                )
                .catch(() => false)
            : false;
          if (engaged) {
            await sendSecurityLog(
              services,
              guild.id,
              securityCard(
                "Lockdown triggered",
                [
                  {
                    rows: [
                      {
                        label: "Cause",
                        value: `Mention flood · ${count} mentions in ${windowLabel(config.lockdownWindowSeconds)}`,
                      },
                      {
                        label: "Lockdown",
                        value: durationLabel(config.lockdownDurationMinutes),
                      },
                    ],
                  },
                ],
                { accent: "danger" },
              ),
            );
          }
        }
      }
    }

    let deleted = false;
    if (evaluation.matches.length > 0 && evaluation.deleteMessage) {
      deleted = await message
        .delete()
        .then(() => true)
        .catch(() => false);
    }

    if (evaluation.matches.length > 0 && evaluation.alert) {
      await sendAlert(message, member, evaluation.reasons, config);
    }

    const filterTimeout = selectFilterTimeout(config, evaluation);
    if (filterTimeout) {
      const result = await executeAutomodPunishment({
        services,
        guild,
        security,
        member,
        punishment: filterTimeout,
      });
      if (result.outcome !== "failed") {
        await sendSecurityLog(
          services,
          guild.id,
          securityCard(
            "Automod filter",
            [
              {
                rows: [
                  { label: "Member", value: `<@${member.id}>` },
                  { label: "Channel", value: `<#${message.channelId}>` },
                  { label: "Matched", value: evaluation.reasons.join(", ") },
                  {
                    label: "Action",
                    value: `Timed out for ${durationLabel(filterTimeout.minutes)}`,
                  },
                ],
              },
            ],
            { accent: "warning", footer: `Member ID ${member.id}` },
          ),
        );
        return;
      }
    }

    const punishment = selectHeatPunishment(config, total, previous);
    if (!punishment) {
      if (evaluation.matches.length > 0 && evaluation.log) {
        await sendSecurityLog(
          services,
          guild.id,
          securityCard(
            "Automod filter",
            [
              {
                rows: [
                  { label: "Member", value: `<@${member.id}>` },
                  { label: "Channel", value: `<#${message.channelId}>` },
                  { label: "Matched", value: evaluation.reasons.join(", ") },
                  { label: "Heat", value: String(total) },
                ],
              },
            ],
            { accent: "warning", footer: `Member ID ${member.id}` },
          ),
        );
      }
      return;
    }

    const result = await executeAutomodPunishment({
      services,
      guild,
      security,
      member,
      punishment,
    });
    if (result.outcome === "warned") {
      await sendWarningCard(message, total, config, deleted);
    }
    if (result.heatCleared) {
      await deleteStored(services, heatKey(guild.id, member.id));
    }
    await sendSecurityLog(
      services,
      guild.id,
      securityCard(
        "Automod escalation",
        [
          {
            rows: [
              { label: "Member", value: `<@${member.id}>` },
              { label: "Channel", value: `<#${message.channelId}>` },
              { label: "Heat", value: String(total) },
              {
                label: "Matched",
                value: evaluation.reasons.join(", ") || "Heat",
              },
              { label: "Action", value: result.outcome },
            ],
          },
        ],
        { accent: "danger", footer: `Member ID ${member.id}` },
      ),
    );
  },
};
