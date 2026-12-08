export const DefaultPrefix = process.env.DEFAULT_PREFIX ?? ",";

/**
 * Every in-process cache TTL, in milliseconds. Values never live at the call
 * site: a cache without a stated budget is a cache without a bound.
 */
export const TTL = {
  cacheL1: 5_000,
  cacheNegative: 15_000,
  guildConfig: 60_000,
  moduleConfig: 15_000,
  moduleData: 60_000,
  moduleDataVersion: 120_000,
  moduleDataNegative: 10_000,
  moduleDataL1: 10_000,
  blacklist: 60_000,
} as const;
