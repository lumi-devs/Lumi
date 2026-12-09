function assertSegment(segment: string): string {
  if (segment.includes(":")) {
    throw new Error("Redis key segment must not contain ':'");
  }
  return segment;
}

export function createKeys(namespace = "lumi") {
  assertSegment(namespace);
  const prefix = (parts: string[]): string =>
    [namespace, ...parts.map(assertSegment)].join(":");

  return {
    quarantine: (guildId: string, userId: string) =>
      prefix(["mod", guildId, "quarantine", userId]),
    panic: (guildId: string) => prefix(["security", "panic", guildId]),
    lock: (name: string) => `${prefix(["lock"])}:${name.length}:${name}`,
    moduleLock: (guildId: string, moduleName: string) =>
      prefix(["lock", "module", guildId, moduleName]),
  };
}

export const TTL = {
  config: 120,
  lock: 10,
  audioSaved: 600,
} as const;
