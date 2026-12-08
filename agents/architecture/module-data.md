# Module data helper

`services.db.moduleData` is the generic durable store for module state that
does not warrant its own table or typed helper namespace. Rows are scoped to a
guild, a user, or the bot as a whole.

Source: `packages/db/src/helpers/moduleData.ts`; Prisma model `ModuleData`;
schema export types `ModuleDataEntry`, `ModuleDataListPage`, `ModuleDataScope`.

## Shape

A row is keyed by `(scope, guildId, moduleName, targetId, key)` and stores an
arbitrary JSON `value` plus an optional `expiresAt`.

- `scope: "guild"` requires a `guildId`; unique on
  `(guildId, moduleName, targetId, key)`.
- `scope: "user"` and `scope: "global"` require `guildId: null`; unique on
  `(moduleName, targetId, key)`.
- A database CHECK constraint enforces the scope/nullability pairing.

```ts
await services.db.moduleData.set(
  guildId,
  moduleName,
  targetId,
  key,
  value,
  {
    ttlMs: 60_000,
  },
);
const value = await services.db.moduleData.get<T>(
  guildId,
  moduleName,
  targetId,
  key,
);

await services.db.moduleData.set(
  null,
  moduleName,
  `user:${userId}`,
  key,
  value,
);
```

## `services.data` accessors

`createScopedDataStore` maps accessors onto the scopes:

- `guild(guildId)`, `member(guildId, userId)`, `channel(guildId, channelId)`,
  `role(guildId, roleId)` write `scope: "guild"`.
- `user(userId)` writes `scope: "user"` with `targetId: "user:<id>"` and
  `guildId: null`.
- `global()` writes `scope: "global"` with `targetId: "global"` and
  `guildId: null`.
- `custom(namespace, ...ids)` writes `scope: "global"` with a
  `custom:<encoded>` target.

## Rules

- Use the loaded module name (`services.moduleName` where available) as
  `moduleName`; do not share one namespace across modules.
- Values are cached for 60 seconds by default. Mutations invalidate through the
  helper; do not write the table directly.
- Failed writes throw. Foreign-key and CHECK violations are never swallowed.
- Expired rows are treated as absent and deleted lazily on read. The
  `module-data-retention` scheduler job (`src/index.ts`, every 5 minutes) also
  deletes, in bounded global batches, rows that expired more than 24 hours ago.
- Store JSON-serializable values. Prefer a small explicit object shape over
  nested blobs.
- Use typed helpers (`economy`, `leveling`, `tickets`, and so on) when the data
  has real relational structure or cross-row queries. `moduleData` is for
  feature-local key/value state.
- Never read `prisma` or the cache client directly from module code.
- `list` returns `{ rows, hasMore }` ordered by row `id`, with a default page of
  1,000 and a maximum of 5,000. Paginate by passing `after: { id: last.id }`
  from the previous page; a saturated page logs once per module namespace.
- `set` has no compare-and-swap. Wrap read-modify-write sequences in
  `withKeyLock(services, key, task)` from `@lumi/module-kit`, or
  `accessor.withLock(key, task)`.
