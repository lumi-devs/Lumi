import type { ModuleServices } from "@lumi/module-kit";
import { buildRetentionWhere } from "./policy.js";

export async function cleanupDeliveredReminders(
  services: ModuleServices,
  now = new Date(),
): Promise<number> {
  const result = await services.db.utility.reminders.deleteRetention(
    buildRetentionWhere(now),
  );

  if (result.count > 0) {
    services.observability?.logger?.info?.("reminder retention cleanup", {
      removed: result.count,
    });
  }
  return result.count;
}
