export { AddonManager, type AddonManagerOptions } from "./manager.js";
export { repoNameFromUrl } from "./repoName.js";
export type {
  AddonFindingSummary,
  AddonInstallReport,
  AddonLogger,
  AddonNotifier,
  AddonRuntime,
  AddonRuntimeProvider,
  AutoUpdateReport,
  AutoUpdateState,
  InstalledAddon,
  ModuleInfo,
  RepoRecord,
  RepoUpdateResult,
  UpdateFailure,
} from "./types.js";
export {
  type AddonFinding,
  type AddonFindingSeverity,
  type AddonValidation,
  describeFindings,
  type ValidateAddonOptions,
  validateAddon,
} from "./validate.js";
