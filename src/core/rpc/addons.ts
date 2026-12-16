import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddonManager } from "@lumi/downloader";
import type { Logger } from "@lumi/observability";
import {
  createResponseFinisher,
  decodePathPart,
  parseUrl,
  RpcBodyError,
  readJsonRecord,
} from "./shared.js";

export interface AddonRouteOptions {
  addons: AddonManager;
  logger?: Logger;
}

export function createAddonHandler(
  options: AddonRouteOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { addons } = options;

  return async function handleAddonRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const startedAt = performance.now();
    const url = parseUrl(req);
    const route = url.pathname;
    const method = req.method ?? "GET";
    const finish = createResponseFinisher(req, res, route, startedAt);

    try {
      if (route === "/api/v1/addons") {
        if (method !== "GET") {
          finish(405, { error: "method_not_allowed" });
          return;
        }
        const [repos, installed, autoUpdate] = await Promise.all([
          addons.listRepos(),
          addons.listInstalled(),
          addons.getAutoUpdate(),
        ]);
        const withCandidates = await Promise.all(
          repos.map(async (repo) => ({
            ...repo,
            candidates: await addons.listRepoModules(repo.name).catch(() => []),
          })),
        );
        finish(200, { repos: withCandidates, installed, autoUpdate });
        return;
      }

      if (route === "/api/v1/addons/repos") {
        if (method !== "POST") {
          finish(405, { error: "method_not_allowed" });
          return;
        }
        const parsed = await readJsonRecord(req);
        if (!parsed.ok) {
          finish(parsed.status, { error: parsed.error });
          return;
        }
        const body = parsed.body;
        if (
          typeof body.name !== "string" ||
          typeof body.url !== "string" ||
          (body.branch !== undefined && typeof body.branch !== "string")
        ) {
          finish(400, { error: "invalid_body" });
          return;
        }
        const repo = await addons.addRepo(
          body.name,
          body.url,
          typeof body.branch === "string" ? body.branch : undefined,
        );
        finish(201, { repo });
        return;
      }

      const repoMatch = route.match(/^\/api\/v1\/addons\/repos\/([^/]+)$/);
      if (repoMatch) {
        const name = decodePathPart(repoMatch[1] ?? "");
        if (!name) {
          finish(400, { error: "invalid_path" });
          return;
        }
        if (method !== "DELETE") {
          finish(405, { error: "method_not_allowed" });
          return;
        }
        await addons.removeRepo(name);
        finish(200, { ok: true });
        return;
      }

      const updateMatch = route.match(
        /^\/api\/v1\/addons\/repos\/([^/]+)\/update$/,
      );
      if (updateMatch) {
        const name = decodePathPart(updateMatch[1] ?? "");
        if (!name) {
          finish(400, { error: "invalid_path" });
          return;
        }
        if (method !== "POST") {
          finish(405, { error: "method_not_allowed" });
          return;
        }
        const result = await addons.updateRepo(name);
        finish(200, { result });
        return;
      }

      if (route === "/api/v1/addons/install") {
        if (method !== "POST") {
          finish(405, { error: "method_not_allowed" });
          return;
        }
        const parsed = await readJsonRecord(req);
        if (!parsed.ok) {
          finish(parsed.status, { error: parsed.error });
          return;
        }
        const body = parsed.body;
        if (
          typeof body.repo !== "string" ||
          typeof body.module !== "string"
        ) {
          finish(400, { error: "invalid_body" });
          return;
        }
        const report = await addons.install(body.repo, body.module);
        finish(200, { ok: true, advisory: report.advisory.length });
        return;
      }
      const moduleMatch = route.match(/^\/api\/v1\/addons\/modules\/([^/]+)$/);
      if (moduleMatch) {
        const name = decodePathPart(moduleMatch[1] ?? "");
        if (!name) {
          finish(400, { error: "invalid_path" });
          return;
        }
        if (method !== "DELETE") {
          finish(405, { error: "method_not_allowed" });
          return;
        }
        await addons.uninstall(name);
        finish(200, { ok: true });
        return;
      }

      const pinMatch = route.match(
        /^\/api\/v1\/addons\/modules\/([^/]+)\/pin$/,
      );
      if (pinMatch) {
        const name = decodePathPart(pinMatch[1] ?? "");
        if (!name) {
          finish(400, { error: "invalid_path" });
          return;
        }
        if (method !== "POST") {
          finish(405, { error: "method_not_allowed" });
          return;
        }
        const parsed = await readJsonRecord(req);
        if (!parsed.ok) {
          finish(parsed.status, { error: parsed.error });
          return;
        }
        const body = parsed.body;
        if (typeof body.pinned !== "boolean") {
          finish(400, { error: "invalid_body" });
          return;
        }
        await addons.setPinned(name, body.pinned);
        finish(200, { ok: true });
        return;
      }

      finish(404, { error: "not found" });
    } catch (error) {
      if (error instanceof RpcBodyError) {
        finish(error.status, { error: error.code });
        return;
      }
      options.logger?.error("Add-on RPC request failed", {
        route,
        method,
        error,
      });
      finish(400, { error: "addon_operation_failed" });
    }
  };
}
