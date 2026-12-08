import { type PermissionResolvable, PermissionsBitField } from "discord.js";

export interface PermissionChecker {
  has(permission: PermissionResolvable): boolean;
}

const flagNamesByBit: ReadonlyArray<readonly [string, bigint]> = (() => {
  const seen = new Set<bigint>();
  const entries: Array<readonly [string, bigint]> = [];
  for (const [name, bit] of Object.entries(PermissionsBitField.Flags)) {
    if (seen.has(bit)) continue;
    seen.add(bit);
    entries.push([name, bit]);
  }
  return entries;
})();

/**
 * Returns the Discord permission flag names required by `required` that are not
 * satisfied by `held`. An `Administrator` holder is missing nothing.
 */
export function findMissingPermissions(
  required: readonly PermissionResolvable[],
  held: PermissionChecker | null | undefined,
): string[] {
  if (required.length === 0) return [];
  if (held?.has(PermissionsBitField.Flags.Administrator)) return [];
  const requiredBits = PermissionsBitField.resolve(
    required as PermissionResolvable[],
  );
  if (requiredBits === 0n) return [];
  const missing: string[] = [];
  for (const [name, bit] of flagNamesByBit) {
    if ((requiredBits & bit) === bit && !held?.has(bit)) {
      missing.push(name);
    }
  }
  return missing;
}
