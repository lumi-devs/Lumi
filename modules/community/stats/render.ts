import { isSnowflake, type ModuleServices } from "@lumi/module-kit";
import {
  type CardReply,
  type CardSection,
  createActionButton,
  makeCard,
  mediaCard,
  renderAttachment,
  renderImage,
  row,
} from "@lumi/ui";
import {
  type AttachmentBuilder,
  ButtonStyle,
  type ChatInputCommandInteraction,
  type Guild,
  type InteractionEditReplyOptions,
} from "discord.js";
import { resolveLeaderboardNames } from "../../shared/leaderboard.js";
import { DefaultLookback, type Lookback, LookbackValues } from "./constants.js";
import {
  loadGuildTotals,
  loadMessageStats,
  loadSnapshotStats,
  loadTopStats,
  loadUserStats,
  loadVoiceStats,
  type TopType,
} from "./queries.js";
import { parseLookback } from "./ranges.js";
import { generateStatsCard, type StatsCardPayload } from "./statsCard.js";
import {
  buildChannelsPayload,
  buildMembersPayload,
  buildMessagesPayload,
  buildServerPayload,
  buildStatusPayload,
  buildTopPayload,
  buildUserPayload,
  buildVoicePayload,
  requireSnapshot,
  requireTotals,
  type ViewData,
} from "./views/index.js";

export const StatsSubcommands = [
  "server",
  "members",
  "channels",
  "status",
  "messages",
  "voice",
  "user",
  "top",
] as const;
export type StatsSubcommand = (typeof StatsSubcommands)[number];

export const TopTypes: TopType[] = [
  "message-users",
  "voice-users",
  "message-channels",
  "voice-channels",
];

export interface StatsState {
  sub: StatsSubcommand;
  view: "overview" | "chart";
  lookback: Lookback;
  ownerId: string;
  target: string;
  page: number;
}

export type StatsAction = "refresh" | "toggle" | "range" | "page" | "topcat";

export function encodeStatsId(
  state: StatsState,
  action: StatsAction,
  patch: Partial<StatsState> = {},
): string {
  const next = { ...state, ...patch };
  return [
    "stats",
    action,
    next.sub,
    next.view,
    next.lookback,
    next.ownerId,
    next.target || "0",
    String(next.page),
  ].join(":");
}

export interface ParsedStatsId {
  action: StatsAction;
  state: StatsState;
}

export function parseStatsId(customId: string): ParsedStatsId | null {
  const parts = customId.split(":");
  if (parts.length !== 8 || parts[0] !== "stats") return null;
  const [, action, sub, view, lookback, ownerId, target, pageText] = parts;
  if (!action || !sub || !view || !lookback || !ownerId || !target) return null;
  if (!isSnowflake(ownerId)) return null;
  if (!(StatsSubcommands as readonly string[]).includes(sub)) return null;
  if (!(TopTypes as readonly string[]).includes(target) && target !== "0") {
    if (!isSnowflake(target)) return null;
  }
  if (view !== "overview" && view !== "chart") return null;
  if (!(LookbackValues as readonly string[]).includes(lookback)) return null;
  if (!["refresh", "toggle", "range", "page", "topcat"].includes(action)) {
    return null;
  }
  const page = Number.parseInt(pageText ?? "1", 10);
  return {
    action: action as StatsAction,
    state: {
      sub: sub as StatsSubcommand,
      view,
      lookback: lookback as Lookback,
      ownerId,
      target: target === "0" ? "" : target,
      page: Number.isFinite(page) && page > 0 ? page : 1,
    },
  };
}

function targetFor(state: StatsState): string {
  if (state.sub === "top") {
    return (TopTypes as readonly string[]).includes(state.target)
      ? state.target
      : TopTypes[0]!;
  }
  return state.target;
}

export function buildStatsActionRows(
  state: StatsState,
  totalPages = 1,
): ReturnType<typeof row>[] {
  const rows: ReturnType<typeof row>[] = [];
  rows.push(
    row(
      ...LookbackValues.map((lookback) =>
        createActionButton({
          customId: encodeStatsId(state, "range", { lookback, page: 1 }),
          label: lookback,
          style:
            lookback === state.lookback
              ? ButtonStyle.Primary
              : ButtonStyle.Secondary,
          disabled: lookback === state.lookback,
        }),
      ),
    ),
  );

  rows.push(
    row(
      createActionButton({
        customId: encodeStatsId(state, "refresh"),
        label: "Refresh",
        emoji: "🔄",
        style: ButtonStyle.Secondary,
      }),
      createActionButton({
        customId: encodeStatsId(state, "toggle", {
          view: state.view === "overview" ? "chart" : "overview",
        }),
        label: state.view === "overview" ? "Chart" : "Overview",
        emoji: state.view === "overview" ? "📈" : "📋",
        style: ButtonStyle.Primary,
      }),
    ),
  );

  if (state.sub === "top") {
    const currentType = targetFor(state);
    rows.push(
      row(
        ...TopTypes.map((type) =>
          createActionButton({
            customId: encodeStatsId(state, "topcat", {
              target: type,
              page: 1,
            }),
            label:
              type === "message-users"
                ? "Msg Users"
                : type === "voice-users"
                  ? "Voice Users"
                  : type === "message-channels"
                    ? "Msg Channels"
                    : "Voice Channels",
            style:
              type === currentType
                ? ButtonStyle.Success
                : ButtonStyle.Secondary,
            disabled: type === currentType,
          }),
        ),
      ),
    );
    rows.push(
      row(
        createActionButton({
          customId: encodeStatsId(state, "page", {
            page: Math.max(1, state.page - 1),
          }),
          label: "Prev",
          style: ButtonStyle.Secondary,
          disabled: state.page <= 1,
        }),
        createActionButton({
          customId: "stats:page-indicator",
          label: `Page ${state.page}`,
          style: ButtonStyle.Secondary,
          disabled: true,
        }),
        createActionButton({
          customId: encodeStatsId(state, "page", {
            page: Math.min(totalPages, state.page + 1),
          }),
          label: "Next",
          style: ButtonStyle.Secondary,
          disabled: state.page >= totalPages,
        }),
      ),
    );
  }

  return rows;
}

type FamilyNeed = "none" | "messages" | "voice" | "both";

function familyNeed(sub: StatsSubcommand, target: string): FamilyNeed {
  if (sub === "status" || sub === "user") return "none";
  if (sub === "messages") return "messages";
  if (sub === "voice") return "voice";
  if (sub === "top") {
    return target.startsWith("message") ? "messages" : "voice";
  }
  return "both";
}

async function loadViewData(
  services: ModuleServices,
  guild: Guild,
  state: StatsState,
): Promise<ViewData> {
  const lookback = parseLookback(state.lookback);
  const base = { guild, lookback, view: "overview" as const };
  if (state.sub === "user") return base;

  const need = familyNeed(state.sub, targetFor(state));
  const [totals, message, voice, snapshot] = await Promise.all([
    state.sub === "status"
      ? Promise.resolve(undefined)
      : loadGuildTotals(services, guild.id),
    need === "messages" || need === "both"
      ? loadMessageStats(services, guild.id, lookback)
      : Promise.resolve(undefined),
    need === "voice" || need === "both"
      ? loadVoiceStats(services, guild.id, lookback)
      : Promise.resolve(undefined),
    loadSnapshotStats(services, guild.id, lookback),
  ]);

  return { ...base, totals, message, voice, snapshot };
}

function pickPayload(
  state: StatsState,
  data: ViewData,
  user: Awaited<ReturnType<typeof loadUserStats>> | null,
  top: Awaited<ReturnType<typeof loadTopStats>> | null,
  target: {
    id: string;
    username: string;
    displayName: string;
    createdAt: Date;
    avatarUrl?: string;
    joinedAt?: Date | null;
  } | null,
  names: ReadonlyMap<string, string> | undefined,
): StatsCardPayload {
  const view = state.view;
  switch (state.sub) {
    case "messages":
      return buildMessagesPayload({ ...data, view });
    case "voice":
      return buildVoicePayload({ ...data, view });
    case "members":
      return buildMembersPayload({ ...data, view });
    case "channels":
      return buildChannelsPayload({ ...data, view });
    case "status":
      return buildStatusPayload({ ...data, view });
    case "user": {
      if (!user || !target) throw new Error("User stats target missing");
      return buildUserPayload({
        guild: data.guild,
        lookback: state.lookback,
        view,
        user,
        target,
      });
    }
    case "top": {
      if (!top) throw new Error("Top stats missing");
      return buildTopPayload({
        guild: data.guild,
        lookback: state.lookback,
        view,
        totals: requireTotals(data),
        top,
        snapshot: requireSnapshot(data),
        names,
      });
    }
    default:
      return buildServerPayload({ ...data, view });
  }
}

async function resolveUser(
  services: ModuleServices,
  guild: Guild,
  userId: string,
): Promise<{
  id: string;
  username: string;
  displayName: string;
  createdAt: Date;
  avatarUrl?: string;
  joinedAt?: Date | null;
} | null> {
  const cached = guild.members.cache.get(userId);
  const member =
    cached ?? (await guild.members.fetch(userId).catch(() => null));
  const user =
    member?.user ??
    (await services.client.users.fetch(userId).catch(() => null));
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: member?.displayName ?? user.username,
    createdAt: user.createdAt,
    avatarUrl: user.displayAvatarURL({ size: 256, extension: "png" }),
    joinedAt: member?.joinedAt ?? null,
  };
}

async function topUserNames(
  guild: Guild,
  top: Awaited<ReturnType<typeof loadTopStats>>,
): Promise<Map<string, string> | undefined> {
  if (!top.type.endsWith("users") || top.entries.length === 0) return undefined;
  const ids = top.entries.map((entry) => entry.key);
  const resolved = await resolveLeaderboardNames(guild, ids).catch(
    () => new Map<string, string>(),
  );
  const names = new Map<string, string>();
  for (const id of ids) {
    const member = guild.members.cache.get(id);
    names.set(
      id,
      member?.displayName ||
        member?.user.username ||
        resolved.get(id) ||
        "Former member",
    );
  }
  return names;
}

function fallbackSections(payload: StatsCardPayload): CardSection[] {
  const list = payload.lists[0];
  const sections: CardSection[] = [];

  for (const box of payload.boxes) {
    if (sections.length >= (list ? 2 : 3)) break;
    const rows = box.big
      ? [`**${box.big.value}** ${box.big.label}`]
      : box.rows.slice(0, 5).map((line) => `**${line.label}** — ${line.value}`);
    if (rows.length > 0) sections.push({ label: box.title, rows });
  }

  if (list) {
    const rows = list.items
      .slice(0, 4)
      .map((item) => `**${item.label}** — ${item.value}`);
    if (list.items.length > 4) {
      rows.push(`-# ${list.items.length - 4} more on the full chart.`);
    }
    if (rows.length > 0) sections.push({ label: list.title, rows });
  }

  return sections.slice(0, 3);
}

export interface RenderedStats {
  card: CardReply;
  files: AttachmentBuilder[];
}

export async function buildStatsReply(
  payload: StatsCardPayload,
  state: StatsState,
  image: Buffer | null,
  totalPages = 1,
): Promise<RenderedStats> {
  const actionRows = buildStatsActionRows(state, totalPages);
  if (image) {
    const rendered = await renderImage(image, { name: "stats" });
    return {
      card: mediaCard("", [], rendered.reference, actionRows, {
        accent: "info",
        footer: payload.footer,
      }),
      files: [renderAttachment(rendered)],
    };
  }

  return {
    card: makeCard("info", payload.title, fallbackSections(payload), {
      subtitle: payload.subtitle,
      footer: payload.footer,
      actionRows,
    }),
    files: [],
  };
}

export async function renderStats(
  services: ModuleServices,
  guild: Guild,
  state: StatsState,
): Promise<RenderedStats> {
  const lookback = parseLookback(state.lookback);
  const data = await loadViewData(services, guild, state);
  const isTop = state.sub === "top";
  const isUser = state.sub === "user";
  const topType = targetFor(state) as TopType;
  const family = topType.startsWith("message") ? data.message : data.voice;

  const [user, top] = await Promise.all([
    isUser ? loadUserStats(services, guild.id, state.target, lookback) : null,
    isTop && family ? Promise.resolve(loadTopStats(topType, family, state.page)) : null,
  ]);
  const target = isUser
    ? await resolveUser(services, guild, state.target)
    : null;
  const names = isTop && top ? await topUserNames(guild, top) : undefined;
  const payload = pickPayload(state, data, user, top, target, names);
  const current = top ? { ...state, page: top.page } : state;

  let image: Buffer | null = null;
  try {
    image = await generateStatsCard(payload);
  } catch (error) {
    services.observability.logger.warn("[stats] card generation failed", {
      error,
    });
  }

  return buildStatsReply(payload, current, image, top?.totalPages ?? 1);
}

export async function replyStats(
  interaction: ChatInputCommandInteraction,
  services: ModuleServices,
  guild: Guild,
  state: StatsState,
): Promise<void> {
  await interaction.deferReply();
  const rendered = await renderStats(services, guild, state);
  const options: InteractionEditReplyOptions = {
    ...rendered.card,
    ...(rendered.files.length > 0 ? { files: rendered.files } : {}),
  };
  await interaction.editReply(options);
}

export async function editStats(
  interaction: {
    editReply(options: InteractionEditReplyOptions): Promise<unknown>;
  },
  services: ModuleServices,
  guild: Guild,
  state: StatsState,
): Promise<void> {
  const rendered = await renderStats(services, guild, state);
  const options: InteractionEditReplyOptions = {
    ...rendered.card,
    ...(rendered.files.length > 0 ? { files: rendered.files } : {}),
  };
  await interaction.editReply(options);
}

export function defaultState(
  sub: StatsSubcommand,
  ownerId: string,
  overrides: Partial<StatsState> = {},
): StatsState {
  return {
    sub,
    view: "overview",
    lookback: DefaultLookback,
    ownerId,
    target: "",
    page: 1,
    ...overrides,
  };
}
