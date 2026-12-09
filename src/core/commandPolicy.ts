import * as ui from "@lumi/ui";
import {
  ChannelType,
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import type { ConfigService } from "./ConfigService.js";
import type {
  BuiltinCommandDefinition,
  CommandRegistry,
  RegisteredCommand,
} from "./modules.js";

/** Upper bound for `channels.autoDeleteResponses`; also enforced by `/command-policy`. */
export const MaxAutoDeleteSeconds = 86_400;

/** Pending response deletions kept in memory. New requests are dropped past this cap. */
export const DefaultResponseDeleteCapacity = 500;

const InteractionResponseFetchLimit = 100;
const PrefixResponseFetchLimit = 50;

const IgnoredChannelCategories = [
  "threads",
  "forum",
  "voice",
  "stage",
  "announcement",
  "category",
] as const;

type IgnoredChannelCategory = (typeof IgnoredChannelCategories)[number];

export type ChannelKind =
  | "thread"
  | "forum"
  | "voice"
  | "stage"
  | "announcement"
  | "category"
  | "text";

const KindCategoryAliases: Record<ChannelKind, readonly string[]> = {
  thread: ["threads", "thread"],
  forum: ["forum", "forums"],
  voice: ["voice"],
  stage: ["stage"],
  announcement: ["announcement", "announcements", "news"],
  category: ["category", "categories"],
  text: ["text", "texts"],
};

export interface CommandPolicySettings {
  /** Exact command names and `<module>.*` (or `core.*`) wildcards. */
  readonly disabled: readonly string[];
  /** Channel id → extra entries disabled only in that channel. */
  readonly channels: Readonly<Record<string, readonly string[]>>;
  /** Prefix replies for a disabled command; defaults to silent. */
  readonly silent: boolean;
}

export interface ChannelPolicySettings {
  /** Channel ids where every non-owner command is ignored. */
  readonly ignored: readonly string[];
  /** Channel kinds (for example `threads`) where commands are ignored. */
  readonly ignoredCategories: readonly string[];
  /** Seconds before the bot deletes its own command response; 0 disables it. */
  readonly autoDeleteResponses: number;
}

export type PolicyCommand = Pick<
  RegisteredCommand,
  "data" | "module" | "ownerOnly" | "requiresAdmin"
>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringList(value: unknown, lowercase = false): string[] {
  if (!Array.isArray(value)) return [];
  const entries = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    entries.add(lowercase ? trimmed.toLowerCase() : trimmed);
  }
  return [...entries];
}

function autoDeleteSeconds(value: unknown): number {
  const seconds = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(MaxAutoDeleteSeconds, Math.floor(seconds));
}

export function readCommandPolicy(value: unknown): CommandPolicySettings {
  const record = asRecord(value);
  const channels: Record<string, string[]> = {};
  const channelRecord = asRecord(record?.channels);
  if (channelRecord) {
    for (const [channelId, entries] of Object.entries(channelRecord)) {
      const list = stringList(entries, true);
      if (list.length > 0) channels[channelId] = list;
    }
  }
  return {
    disabled: stringList(record?.disabled, true),
    channels,
    silent: record?.silent !== false,
  };
}

export function readChannelPolicy(value: unknown): ChannelPolicySettings {
  const record = asRecord(value);
  return {
    ignored: stringList(record?.ignored),
    ignoredCategories: stringList(record?.ignoredCategories, true),
    autoDeleteResponses: autoDeleteSeconds(record?.autoDeleteResponses),
  };
}

/** Admin and owner commands are never disable-able. */
export function isDisableable(command: PolicyCommand): boolean {
  return !command.ownerOnly && !command.requiresAdmin;
}

/** Wildcard group for a command: its owning module, or `core` for built-ins. */
export function commandPolicyGroup(command: PolicyCommand): string {
  return (command.module ?? "core").toLowerCase();
}

function matchesPolicyEntry(entry: string, command: PolicyCommand): boolean {
  return (
    entry === command.data.name.toLowerCase() ||
    entry === `${commandPolicyGroup(command)}.*`
  );
}

export function isCommandDisabled(
  policy: CommandPolicySettings,
  command: PolicyCommand,
  channelId?: string | null,
): boolean {
  if (policy.disabled.some((entry) => matchesPolicyEntry(entry, command))) {
    return true;
  }
  if (!channelId) return false;
  return (policy.channels[channelId] ?? []).some((entry) =>
    matchesPolicyEntry(entry, command),
  );
}

export function channelKindOf(channel: unknown): ChannelKind | undefined {
  if (typeof channel !== "object" || channel === null) return undefined;
  const candidate = channel as { type?: unknown; isThread?: unknown };
  if (typeof candidate.isThread === "function") {
    try {
      if (candidate.isThread()) return "thread";
    } catch {}
  }
  switch (candidate.type) {
    case ChannelType.PublicThread:
    case ChannelType.PrivateThread:
    case ChannelType.AnnouncementThread:
      return "thread";
    case ChannelType.GuildForum:
    case ChannelType.GuildMedia:
      return "forum";
    case ChannelType.GuildVoice:
      return "voice";
    case ChannelType.GuildStageVoice:
      return "stage";
    case ChannelType.GuildAnnouncement:
      return "announcement";
    case ChannelType.GuildCategory:
      return "category";
    case ChannelType.GuildText:
    case ChannelType.DM:
    case ChannelType.GroupDM:
      return "text";
    default:
      return undefined;
  }
}

export function isIgnoredChannel(
  policy: ChannelPolicySettings,
  channelId: string | null | undefined,
  channel?: unknown,
): boolean {
  if (channelId && policy.ignored.includes(channelId)) return true;
  if (policy.ignoredCategories.length === 0) return false;
  const kind = channelKindOf(channel);
  if (!kind) return false;
  const aliases = KindCategoryAliases[kind];
  return policy.ignoredCategories.some((category) =>
    aliases.includes(category),
  );
}

function collectProtectedChannelIds(
  settings: Record<string, unknown>,
): Set<string> {
  const ids = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) ids.add(value);
  };
  const security = asRecord(settings.security);
  add(security?.logChannelId);
  const logChannels = asRecord(settings.logChannels);
  if (logChannels) {
    for (const value of Object.values(logChannels)) add(value);
  }
  const verification = asRecord(settings.verification);
  add(verification?.verificationChannelId);
  const tickets = asRecord(settings.tickets);
  add(tickets?.transcriptChannelId);
  add(tickets?.slaStaffChannelId);
  return ids;
}

export interface AutoDeleteContext {
  readonly channelId: string;
  readonly channel?: unknown;
  /** Ticket threads are never auto-deleted while the tickets module is enabled. */
  readonly ticketsEnabled?: boolean;
}

/**
 * Resolves the auto-delete delay for a command response. Returns 0 when the
 * feature is off, the channel is protected (ticket, verification, or modlog),
 * or the delay is invalid.
 */
export function resolveAutoDeleteDelayMs(
  settings: Record<string, unknown>,
  context: AutoDeleteContext,
): number {
  const policy = readChannelPolicy(settings.channels);
  if (policy.autoDeleteResponses <= 0) return 0;
  if (collectProtectedChannelIds(settings).has(context.channelId)) return 0;
  if (
    context.ticketsEnabled &&
    channelKindOf(context.channel) === "thread"
  ) {
    return 0;
  }
  return policy.autoDeleteResponses * 1_000;
}

/**
 * Bounded, in-process delay queue. Every pending deletion holds one timer and
 * the queue refuses new work past its capacity, so a burst of commands cannot
 * leak an unbounded number of timers.
 */
export class BoundedResponseScheduler {
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    private readonly capacity: number = DefaultResponseDeleteCapacity,
  ) {}

  schedule(task: () => Promise<void> | void, delayMs: number): boolean {
    if (!Number.isFinite(delayMs) || delayMs <= 0) return false;
    if (this.timers.size >= this.capacity) return false;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      Promise.resolve()
        .then(task)
        .catch(() => undefined);
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    this.timers.add(timer);
    return true;
  }

  get size(): number {
    return this.timers.size;
  }

  clear(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

export const responseDeletionScheduler = new BoundedResponseScheduler();

interface DeletableMessage {
  readonly author?: { readonly id?: string } | null;
  readonly interactionMetadata?: { readonly id?: string } | null;
  readonly reference?: { readonly messageId?: string | null } | null;
  delete(): Promise<unknown>;
}

interface FetchableChannel {
  readonly messages?: {
    fetch(query: {
      limit?: number;
      after?: string;
    }): Promise<{ values(): IterableIterator<DeletableMessage> }>;
  };
}

export interface AutoDeleteServices {
  readonly configService: Pick<ConfigService, "getAll">;
  readonly moduleLoader?: { isEnabled(guildId: string, name: string): boolean };
}

async function autoDeleteDelayFor(
  services: AutoDeleteServices,
  guildId: string,
  channelId: string,
  channel: unknown,
): Promise<number> {
  const settings = await services.configService
    .getAll(guildId)
    .catch(() => null);
  if (!settings) return 0;
  return resolveAutoDeleteDelayMs(settings, {
    channelId,
    channel,
    ticketsEnabled: services.moduleLoader?.isEnabled(guildId, "tickets"),
  });
}

async function deleteInteractionResponses(
  interaction: ChatInputCommandInteraction,
  channelId: string,
): Promise<void> {
  const deleteReply = async (): Promise<void> => {
    if (!interaction.replied && !interaction.deferred) return;
    await interaction.deleteReply().catch(() => undefined);
  };

  const channel = await interaction.client.channels
    .fetch(channelId)
    .catch(() => null);
  const messages = (channel as unknown as FetchableChannel | null)?.messages;
  if (!messages) {
    await deleteReply();
    return;
  }
  const fetched = await messages
    .fetch({ after: interaction.id, limit: InteractionResponseFetchLimit })
    .catch(() => null);
  if (!fetched) {
    await deleteReply();
    return;
  }
  const botId = interaction.client.user?.id;
  let removed = 0;
  for (const message of fetched.values()) {
    if (!botId || message.author?.id !== botId) continue;
    if (message.interactionMetadata?.id !== interaction.id) continue;
    const deleted = await message
      .delete()
      .then(() => true)
      .catch(() => false);
    if (deleted) removed += 1;
  }
  if (removed === 0) await deleteReply();
}

/** Schedules deletion of an interaction response and its follow-ups. */
export async function scheduleInteractionAutoDelete(
  interaction: ChatInputCommandInteraction,
  services: AutoDeleteServices,
): Promise<void> {
  const guildId = interaction.guildId;
  const channelId = interaction.channelId;
  if (!guildId || !channelId || interaction.ephemeral) return;
  const delayMs = await autoDeleteDelayFor(
    services,
    guildId,
    channelId,
    interaction.channel,
  );
  if (delayMs <= 0) return;
  responseDeletionScheduler.schedule(
    () => deleteInteractionResponses(interaction, channelId),
    delayMs,
  );
}

interface PrefixMessageLike {
  readonly id: string;
  readonly guildId?: string | null;
  readonly channelId: string;
  readonly channel: unknown;
  readonly client: {
    readonly user?: { readonly id?: string } | null;
  };
}

async function deletePrefixResponses(
  message: PrefixMessageLike,
): Promise<void> {
  const channel = message.channel as FetchableChannel | null;
  if (!channel?.messages) return;
  const fetched = await channel.messages
    .fetch({ after: message.id, limit: PrefixResponseFetchLimit })
    .catch(() => null);
  if (!fetched) return;
  const botId = message.client.user?.id;
  if (!botId) return;
  for (const response of fetched.values()) {
    if (response.author?.id !== botId) continue;
    if (response.reference?.messageId !== message.id) continue;
    await response.delete().catch(() => undefined);
  }
}

/** Schedules deletion of the bot replies to a prefix command message. */
export async function schedulePrefixAutoDelete(
  message: PrefixMessageLike,
  services: AutoDeleteServices,
): Promise<void> {
  if (!message.guildId) return;
  const delayMs = await autoDeleteDelayFor(
    services,
    message.guildId,
    message.channelId,
    message.channel,
  );
  if (delayMs <= 0) return;
  responseDeletionScheduler.schedule(
    () => deletePrefixResponses(message),
    delayMs,
  );
}

interface PolicyCommandOptions {
  readonly registry: CommandRegistry;
  readonly configService: Pick<ConfigService, "get" | "getAll" | "update">;
}

type PolicyTarget = { readonly entry: string };

function resolvePolicyTarget(
  registry: CommandRegistry,
  raw: string,
  mode: "disable" | "enable" = "disable",
): { ok: true; target: PolicyTarget } | { ok: false; error: string } {
  const value = raw.trim().toLowerCase();
  if (value.length === 0) {
    return { ok: false, error: "Give a command name or a `<module>.*` grouping." };
  }
  const allowUnregistered = mode === "enable";
  if (value.endsWith(".*")) {
    const group = value.slice(0, -2);
    if (!/^[a-z][a-z0-9-]*$/.test(group)) {
      return {
        ok: false,
        error: "A wildcard looks like `<module>.*`, for example `economy.*`.",
      };
    }
    const members = registry
      .all()
      .filter((command) => commandPolicyGroup(command) === group);
    if (members.length === 0 && !allowUnregistered) {
      return {
        ok: false,
        error: `No commands belong to \`${group}\`. Use a loaded module name or \`core\`.`,
      };
    }
    if (!members.some(isDisableable) && !allowUnregistered) {
      return {
        ok: false,
        error: `Every command in \`${group}\` is admin-only or owner-only and cannot be disabled.`,
      };
    }
    return { ok: true, target: { entry: `${group}.*` } };
  }

  if (!/^[a-z0-9][a-z0-9_-]*$/.test(value)) {
    return { ok: false, error: `\`${value}\` is not a valid command name.` };
  }
  const command = registry.get(value);
  if (!command) {
    if (allowUnregistered) return { ok: true, target: { entry: value } };
    return {
      ok: false,
      error: `No registered command is named \`${value}\`. Pick one from autocomplete.`,
    };
  }
  if (!isDisableable(command) && !allowUnregistered) {
    return {
      ok: false,
      error: `\`/${command.data.name}\` is an admin or owner command and can never be disabled.`,
    };
  }
  return { ok: true, target: { entry: command.data.name.toLowerCase() } };
}

function commandPolicyValue(
  policy: CommandPolicySettings,
): Record<string, unknown> {
  return {
    disabled: [...policy.disabled],
    channels: Object.fromEntries(
      Object.entries(policy.channels).map(([channelId, entries]) => [
        channelId,
        [...entries],
      ]),
    ),
    silent: policy.silent,
  };
}

function channelPolicyValue(
  policy: ChannelPolicySettings,
  base: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...base,
    ignored: [...policy.ignored],
    ignoredCategories: [...policy.ignoredCategories],
    autoDeleteResponses: policy.autoDeleteResponses,
  };
}

function policySettingsRecord(value: unknown): Record<string, unknown> {
  return asRecord(value) ?? {};
}

function unresolvedEntries(
  registry: CommandRegistry,
  entries: readonly string[],
): string[] {
  const resolved = new Set<string>();
  for (const command of registry.all()) {
    resolved.add(command.data.name.toLowerCase());
    resolved.add(`${commandPolicyGroup(command)}.*`);
  }
  return entries.filter((entry) => !resolved.has(entry));
}

function formatEntries(entries: readonly string[]): string {
  if (entries.length === 0) return "None";
  return ui.fitLines(entries.map((entry) => `\`${entry}\``), 900);
}

function listCard(
  registry: CommandRegistry,
  commandPolicy: CommandPolicySettings,
  channelPolicy: ChannelPolicySettings,
): ui.CardReply {
  const perChannel = Object.entries(commandPolicy.channels)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(
      ([channelId, entries]) =>
        `<#${channelId}> — ${entries.map((entry) => `\`${entry}\``).join(", ")}`,
    );
  const stale = unresolvedEntries(registry, commandPolicy.disabled);

  const commandRows: string[] = [
    `**Disabled:** ${formatEntries(commandPolicy.disabled)}`,
  ];
  if (perChannel.length > 0) {
    commandRows.push(`**Per-channel:**\n${ui.fitLines(perChannel, 900)}`);
  }
  if (stale.length > 0) {
    commandRows.push(
      `**Stale entries:** ${formatEntries(stale)} (no loaded command matches; they are kept but inert)`,
    );
  }

  const channelRows: string[] = [
    `**Ignored channels:** ${formatEntries(channelPolicy.ignored)}`,
    `**Ignored categories:** ${formatEntries(channelPolicy.ignoredCategories)}`,
    `**Auto-delete responses:** ${
      channelPolicy.autoDeleteResponses > 0
        ? `${channelPolicy.autoDeleteResponses}s`
        : "Off"
    }`,
    `**Prefix replies to disabled commands:** ${
      commandPolicy.silent ? "Silent" : "Visible"
    }`,
  ];

  return ui.makeInfoCard(
    "Command policy",
    [
      { label: "Commands", rows: commandRows },
      { label: "Channels", rows: channelRows },
    ],
    {
      subtitle: "Server-wide, per-channel, and channel-ignore rules.",
      footer:
        "Admin and owner commands are never disabled. Owners bypass every rule.",
    },
  );
}

export function createCommandPolicyCommand(
  options: PolicyCommandOptions,
): BuiltinCommandDefinition {
  const { registry, configService } = options;

  return {
    requiresAdmin: true,
    guildOnly: true,
    userPermissions: [PermissionFlagsBits.ManageGuild],
    data: new SlashCommandBuilder()
      .setName("command-policy")
      .setDescription("Disable commands, ignore channels, and auto-delete replies")
      .addSubcommand((subcommand) =>
        subcommand
          .setName("disable")
          .setDescription("Disable a command or a module group everywhere")
          .addStringOption((option) =>
            option
              .setName("command")
              .setDescription("Command name or <module>.* group")
              .setRequired(true)
              .setAutocomplete(true),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("enable")
          .setDescription("Re-enable a command or a module group")
          .addStringOption((option) =>
            option
              .setName("command")
              .setDescription("Command name or <module>.* group")
              .setRequired(true)
              .setAutocomplete(true),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("list")
          .setDescription("Show the active command and channel policy"),
      )
      .addSubcommandGroup((group) =>
        group
          .setName("channel")
          .setDescription("Disable a command only inside one channel")
          .addSubcommand((subcommand) =>
            subcommand
              .setName("disable")
              .setDescription("Disable a command in one channel")
              .addChannelOption((option) =>
                option
                  .setName("channel")
                  .setDescription("Channel to restrict")
                  .setRequired(true),
              )
              .addStringOption((option) =>
                option
                  .setName("command")
                  .setDescription("Command name or <module>.* group")
                  .setRequired(true)
                  .setAutocomplete(true),
              ),
          )
          .addSubcommand((subcommand) =>
            subcommand
              .setName("enable")
              .setDescription("Remove a channel restriction")
              .addChannelOption((option) =>
                option
                  .setName("channel")
                  .setDescription("Channel to restore")
                  .setRequired(true),
              )
              .addStringOption((option) =>
                option
                  .setName("command")
                  .setDescription("Command name or <module>.* group")
                  .setRequired(true)
                  .setAutocomplete(true),
              ),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("ignore")
          .setDescription("Ignore commands in a channel or channel category")
          .addChannelOption((option) =>
            option
              .setName("channel")
              .setDescription("Channel to ignore")
              .setRequired(false),
          )
          .addStringOption((option) =>
            option
              .setName("category")
              .setDescription("Channel kind to ignore")
              .setRequired(false)
              .addChoices(
                ...IgnoredChannelCategories.map((category) => ({
                  name: category,
                  value: category,
                })),
              ),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("unignore")
          .setDescription("Stop ignoring a channel or channel category")
          .addChannelOption((option) =>
            option
              .setName("channel")
              .setDescription("Channel to restore")
              .setRequired(false),
          )
          .addStringOption((option) =>
            option
              .setName("category")
              .setDescription("Channel kind to restore")
              .setRequired(false)
              .addChoices(
                ...IgnoredChannelCategories.map((category) => ({
                  name: category,
                  value: category,
                })),
              ),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("auto-delete")
          .setDescription("Delete bot replies after a delay (0 turns it off)")
          .addIntegerOption((option) =>
            option
              .setName("seconds")
              .setDescription("Delay in seconds, 0-86400")
              .setRequired(true)
              .setMinValue(0)
              .setMaxValue(MaxAutoDeleteSeconds),
          ),
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("silent")
          .setDescription("Hide or show the prefix reply for disabled commands")
          .addBooleanOption((option) =>
            option
              .setName("enabled")
              .setDescription("True hides the reply; false shows it")
              .setRequired(true),
          ),
      ),
    async autocomplete(interaction): Promise<void> {
      const focused = interaction.options.getFocused().toLowerCase();
      const entries = new Set<string>();
      for (const command of registry.all()) {
        if (!isDisableable(command)) continue;
        entries.add(command.data.name);
        entries.add(`${commandPolicyGroup(command)}.*`);
      }
      const matches = [...entries]
        .filter((entry) => entry.toLowerCase().includes(focused))
        .sort((left, right) => left.localeCompare(right))
        .slice(0, 25);
      await interaction.respond(
        matches.map((entry) => ({ name: entry, value: entry })),
      );
    },
    async execute(interaction): Promise<void> {
      const guildId = interaction.guildId;
      if (!guildId) {
        await interaction.reply(
          ui.ephemeralCard(
            ui.makeErrorCard(
              "Server Only",
              "Command policy can only be changed in a server.",
            ),
          ),
        );
        return;
      }

      const group = interaction.options.getSubcommandGroup(false);
      const subcommand = interaction.options.getSubcommand(true);
      const reply = (card: ui.CardReply): Promise<unknown> =>
        interaction.reply(ui.ephemeralCard(card));
      const fail = (message: string): Promise<unknown> =>
        reply(ui.makeErrorCard("Command policy", message));

      if (group === "channel") {
        const channel = interaction.options.getChannel("channel", true);
        const raw = interaction.options.getString("command", true);
        const resolved = resolvePolicyTarget(
          registry,
          raw,
          subcommand === "enable" ? "enable" : "disable",
        );
        if (!resolved.ok) {
          await fail(resolved.error);
          return;
        }
        const target = resolved.target.entry;
        const updated = readCommandPolicy(
          await configService.update(guildId, "commands", (value) => {
            const current = readCommandPolicy(value);
            const nextChannels = { ...current.channels };
            const entries = [...(nextChannels[channel.id] ?? [])];
            if (subcommand === "disable") {
              if (!entries.includes(target)) entries.push(target);
            } else {
              const index = entries.indexOf(target);
              if (index >= 0) entries.splice(index, 1);
            }
            if (entries.length > 0) nextChannels[channel.id] = entries;
            else delete nextChannels[channel.id];
            return commandPolicyValue({
              ...current,
              channels: nextChannels,
            });
          }),
        );
        const applied = (updated.channels[channel.id] ?? []).includes(target);
        if (subcommand === "disable") {
          await reply(
            applied
              ? ui.makeSuccessCard(
                  "Channel policy updated",
                  `\`${target}\` is now disabled in <#${channel.id}>.`,
                )
              : ui.makeInfoCard(
                  "Already disabled",
                  `\`${target}\` was already disabled in <#${channel.id}>.`,
                ),
          );
          return;
        }
        await reply(
          applied
            ? ui.makeInfoCard(
                "No change",
                `\`${target}\` is still disabled in <#${channel.id}>.`,
              )
            : ui.makeSuccessCard(
                "Channel policy updated",
                `\`${target}\` is available again in <#${channel.id}>.`,
              ),
        );
        return;
      }

      switch (subcommand) {
        case "disable": {
          const raw = interaction.options.getString("command", true);
          const resolved = resolvePolicyTarget(registry, raw, "disable");
          if (!resolved.ok) {
            await fail(resolved.error);
            return;
          }
          const target = resolved.target.entry;
          const updated = readCommandPolicy(
            await configService.update(guildId, "commands", (value) => {
              const current = readCommandPolicy(value);
              const disabled = [...current.disabled];
              if (!disabled.includes(target)) disabled.push(target);
              return commandPolicyValue({ ...current, disabled });
            }),
          );
          await reply(
            updated.disabled.includes(target)
              ? ui.makeSuccessCard(
                  "Command disabled",
                  `\`${target}\` no longer runs in this server.`,
                )
              : ui.makeInfoCard(
                  "Already disabled",
                  `\`${target}\` was already disabled.`,
                ),
          );
          return;
        }
        case "enable": {
          const raw = interaction.options.getString("command", true);
          const resolved = resolvePolicyTarget(registry, raw, "enable");
          if (!resolved.ok) {
            await fail(resolved.error);
            return;
          }
          const target = resolved.target.entry;
          const current = readCommandPolicy(
            await configService.get(guildId, "commands"),
          );
          if (!target.endsWith(".*")) {
            const command = registry.get(target);
            if (command) {
              const shadowing = current.disabled.find(
                (entry) =>
                  entry.endsWith(".*") &&
                  entry.slice(0, -2) === commandPolicyGroup(command),
              );
              if (shadowing) {
                await fail(
                  `\`/${command.data.name}\` is disabled by \`${shadowing}\`. Enable \`${shadowing}\` instead.`,
                );
                return;
              }
            }
          }
          const updated = readCommandPolicy(
            await configService.update(guildId, "commands", (value) => {
              const latest = readCommandPolicy(value);
              return commandPolicyValue({
                ...latest,
                disabled: latest.disabled.filter((entry) => entry !== target),
              });
            }),
          );
          await reply(
            current.disabled.includes(target) &&
              !updated.disabled.includes(target)
              ? ui.makeSuccessCard(
                  "Command enabled",
                  `\`${target}\` runs again in this server.`,
                )
              : ui.makeInfoCard(
                  "Nothing to enable",
                  `\`${target}\` is not disabled.`,
                ),
          );
          return;
        }
        case "list": {
          const [commandValue, channelValue] = await Promise.all([
            configService.get(guildId, "commands"),
            configService.get(guildId, "channels"),
          ]);
          await reply(
            listCard(
              registry,
              readCommandPolicy(commandValue),
              readChannelPolicy(channelValue),
            ),
          );
          return;
        }
        case "ignore":
        case "unignore": {
          const channel = interaction.options.getChannel("channel");
          const category = interaction.options.getString("category");
          if ((channel === null) === (category === null)) {
            await fail(
              "Choose exactly one of `channel` or `category` so the rule is unambiguous.",
            );
            return;
          }
          const ignoring = subcommand === "ignore";
          if (category !== null) {
            if (
              !IgnoredChannelCategories.includes(
                category as IgnoredChannelCategory,
              )
            ) {
              await fail(
                `Unknown channel category \`${category}\`. Pick a listed option.`,
              );
              return;
            }
            const updated = readChannelPolicy(
              await configService.update(guildId, "channels", (value) => {
                const current = readChannelPolicy(value);
                const categories = current.ignoredCategories.filter(
                  (entry) => entry !== category,
                );
                if (ignoring) categories.push(category);
                return channelPolicyValue(
                  { ...current, ignoredCategories: categories },
                  policySettingsRecord(value),
                );
              }),
            );
            await reply(
              updated.ignoredCategories.includes(category)
                ? ui.makeSuccessCard(
                    "Category ignored",
                    `Commands are ignored in \`${category}\` channels.`,
                  )
                : ui.makeSuccessCard(
                    "Category restored",
                    `Commands run again in \`${category}\` channels.`,
                  ),
            );
            return;
          }
          if (!channel) return;
          const updated = readChannelPolicy(
            await configService.update(guildId, "channels", (value) => {
              const current = readChannelPolicy(value);
              const ignored = current.ignored.filter(
                (entry) => entry !== channel.id,
              );
              if (ignoring) ignored.push(channel.id);
              return channelPolicyValue(
                { ...current, ignored },
                policySettingsRecord(value),
              );
            }),
          );
          await reply(
            updated.ignored.includes(channel.id)
              ? ui.makeSuccessCard(
                  "Channel ignored",
                  `Commands are ignored in <#${channel.id}>.`,
                )
              : ui.makeSuccessCard(
                  "Channel restored",
                  `Commands run again in <#${channel.id}>.`,
                ),
          );
          return;
        }
        case "auto-delete": {
          const seconds = interaction.options.getInteger("seconds", true);
          const updated = readChannelPolicy(
            await configService.update(guildId, "channels", (value) => {
              const current = readChannelPolicy(value);
              return channelPolicyValue(
                { ...current, autoDeleteResponses: seconds },
                policySettingsRecord(value),
              );
            }),
          );
          await reply(
            updated.autoDeleteResponses > 0
              ? ui.makeSuccessCard(
                  "Auto-delete enabled",
                  `Bot command replies are deleted after ${updated.autoDeleteResponses}s, except in ticket, verification, and modlog channels.`,
                )
              : ui.makeSuccessCard(
                  "Auto-delete disabled",
                  "Bot command replies stay until someone deletes them.",
                ),
          );
          return;
        }
        case "silent": {
          const enabled = interaction.options.getBoolean("enabled", true);
          const updated = readCommandPolicy(
            await configService.update(guildId, "commands", (value) => {
              const current = readCommandPolicy(value);
              return commandPolicyValue({ ...current, silent: enabled });
            }),
          );
          await reply(
            ui.makeSuccessCard(
              "Prefix replies updated",
              updated.silent
                ? "Prefix commands stay silent when they are disabled."
                : "Prefix commands reply with a disabled-command card.",
            ),
          );
          return;
        }
        default:
          await fail("That command-policy subcommand is not implemented.");
      }
    },
  };
}
