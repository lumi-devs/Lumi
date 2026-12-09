import type {
  ModuleRpcContext,
  ModuleRpcRoute,
  ModuleServices,
} from "@lumi/module-kit";
import type { MockModuleServicesOverrides } from "@lumi/module-kit/testing";
import { createMockModuleServices } from "@lumi/module-kit/testing";
import type { Client, Guild, GuildMember } from "discord.js";

export const GuildId = "123456789012345678";
export const OtherGuildId = "123456789012345679";
export const AdminId = "223456789012345678";
export const StaffId = "323456789012345678";
export const MemberId = "423456789012345678";
export const BotId = "523456789012345678";
export const StaffRoleId = "623456789012345678";

export interface FakeMemberOptions {
  bot?: boolean;
  roleIds?: string[];
  /** Whether Discord-level permissions (Manage Server/Administrator) are held. */
  permissions?: boolean;
}

const PermissionSet = (allowed: boolean) => ({ has: () => allowed });

export function fakeMember(
  userId: string,
  options: FakeMemberOptions = {},
): GuildMember {
  const roleIds = options.roleIds ?? [];
  return {
    id: userId,
    user: {
      id: userId,
      bot: options.bot ?? false,
      tag: `user-${userId.slice(-4)}#0001`,
    },
    roles: {
      cache: new Map(roleIds.map((roleId) => [roleId, { id: roleId }])),
    },
    permissions: PermissionSet(options.permissions ?? false),
  } as unknown as GuildMember;
}

export interface FakeGuildOptions {
  id?: string;
  ownerId?: string;
  members?: GuildMember[];
  channels?: string[];
}

export function fakeGuild(options: FakeGuildOptions = {}): Guild {
  const id = options.id ?? GuildId;
  const members = new Map(
    (options.members ?? []).map((member) => [member.id, member]),
  );
  const channels = new Map(
    (options.channels ?? []).map((channelId) => [channelId, { id: channelId }]),
  );
  const guild = {
    id,
    ownerId: options.ownerId ?? "923456789012345678",
    members: {
      cache: members,
      fetch: async (target: unknown) => {
        if (typeof target === "string") return members.get(target) ?? null;
        return new Map(members);
      },
    },
    channels: {
      cache: channels,
      fetch: async (channelId: string) => channels.get(channelId) ?? null,
    },
  };
  return guild as unknown as Guild;
}

export function fakeClient(guilds: Guild[]): Client {
  const cache = new Map(guilds.map((guild) => [guild.id, guild]));
  return {
    guilds: {
      cache,
      fetch: async (guildId: string) => cache.get(guildId) ?? null,
    },
    users: { fetch: async () => null },
    isReady: () => true,
  } as unknown as Client;
}

export interface MockServicesOptions {
  guilds: Guild[];
  /** Permit outcome for one node; every node is allowed by default. */
  permit?: (node: string) => boolean;
  moduleConfig?: MockModuleServicesOverrides["moduleConfig"];
}

export function rpcServices(options: MockServicesOptions): ModuleServices {
  const permit = options.permit ?? (() => true);
  return createMockModuleServices({
    client: fakeClient(options.guilds),
    moduleConfig: options.moduleConfig,
    permits: {
      explainPermit: async (input: { permitNode: string }) => ({
        allowed: permit(input.permitNode),
      }),
      hasWhitelistScope: async () => false,
    } as never,
  });
}

export interface RouteCallOptions {
  guildId?: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
  method?: string;
}

export interface RouteResponse {
  status: number;
  body: unknown;
}

export async function callRoute(
  route: ModuleRpcRoute<ModuleServices>,
  services: ModuleServices,
  options: RouteCallOptions = {},
): Promise<RouteResponse> {
  const guildId = options.guildId ?? GuildId;
  const params = { guildId, ...options.params };
  const url = new URL(`http://localhost/api/v1/guilds/${guildId}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  let status = 0;
  let body: unknown = null;
  const ctx: ModuleRpcContext = {
    req: {} as never,
    res: {} as never,
    url,
    pathname: url.pathname,
    method: options.method ?? "POST",
    params,
    finish(nextStatus, nextBody) {
      status = nextStatus;
      body = nextBody;
    },
    async readJsonBody() {
      return options.body;
    },
  };
  await route.handler(ctx, services);
  return { status, body };
}

export function findRoute(
  routes: readonly ModuleRpcRoute<ModuleServices>[],
  path: string,
  method: string,
): ModuleRpcRoute<ModuleServices> {
  const route = routes.find((entry) => {
    if (entry.path !== path) return false;
    const methods = Array.isArray(entry.method) ? entry.method : [entry.method];
    return methods.some((value) => (value ?? "").toUpperCase() === method);
  });
  if (!route) {
    throw new Error(`No ${method} route registered for ${path}`);
  }
  return route;
}
