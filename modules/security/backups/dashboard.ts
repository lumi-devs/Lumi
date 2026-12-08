import type { ModuleRpcContext, ModuleServices } from "@lumi/module-kit";
import { authorizeDashboardActor } from "../../shared/dashboard-auth.js";

export async function handleBackupDelete(
  ctx: ModuleRpcContext,
  services: ModuleServices,
): Promise<void> {
  const body = await ctx.readJsonBody().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    ctx.finish(400, { error: "invalid_body" });
    return;
  }
  const { actorId } = body as { actorId?: unknown };
  const guildId = ctx.params.guildId ?? "";
  const actor = await authorizeDashboardActor(services, guildId, actorId);
  if (!actor.ok) {
    ctx.finish(actor.status, { error: actor.error });
    return;
  }

  const backupId = ctx.params.backupId ?? "";
  const removed = await services.db.security.deleteBackup(
    actor.actor.guild.id,
    backupId,
  );
  if (removed === 0) {
    ctx.finish(404, { error: "backup_not_found" });
    return;
  }
  ctx.finish(200, { ok: true });
}
