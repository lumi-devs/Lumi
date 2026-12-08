-- Security modules are opt-in. New guilds are seeded disabled by manifest
-- `defaultEnabled: false`; this disables them for guilds that predate that.
UPDATE "guild_modules"
SET "enabled" = false,
    "updated_at" = now()
WHERE "module" IN (
  'antinuke',
  'automod',
  'autorecovery',
  'backups',
  'join-gate',
  'panic',
  'verification'
);
