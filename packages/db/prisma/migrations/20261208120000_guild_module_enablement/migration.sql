-- Enablement is GuildModule, or it is off.
--
-- Legacy module config blobs carried a boolean `enabled` key. `false` becomes an
-- explicit disabled `GuildModule` row (an existing row always wins); `true`
-- becomes no row, which is the enabled default. The key is then stripped from
-- the guild settings blob.

INSERT INTO "guild_modules" ("id", "guild_id", "module", "enabled", "config", "updated_at")
SELECT
    'gm_' || replace(gen_random_uuid()::text, '-', ''),
    g."id",
    legacy."module",
    false,
    '{}'::jsonb,
    CURRENT_TIMESTAMP
FROM "guilds" g
CROSS JOIN (
    VALUES
        ('autorole'),
        ('bulkrole'),
        ('voiceroles'),
        ('antinuke'),
        ('automod'),
        ('autorecovery'),
        ('backups'),
        ('betrayal'),
        ('join-gate'),
        ('panic'),
        ('verification'),
        ('reminders')
) AS legacy("module")
WHERE jsonb_typeof(g."settings" -> legacy."module") = 'object'
  AND (g."settings" -> legacy."module" ->> 'enabled') = 'false'
ON CONFLICT ("guild_id", "module") DO NOTHING;

UPDATE "guilds" g
SET "settings" = (
    SELECT jsonb_object_agg(
        entry.key,
        CASE
            WHEN entry.key = ANY (ARRAY[
                'autorole',
                'bulkrole',
                'voiceroles',
                'antinuke',
                'automod',
                'autorecovery',
                'backups',
                'betrayal',
                'join-gate',
                'panic',
                'verification',
                'reminders'
            ])
                 AND jsonb_typeof(entry.value) = 'object'
            THEN entry.value - 'enabled'
            ELSE entry.value
        END
    )
    FROM jsonb_each(g."settings") AS entry
)
WHERE jsonb_typeof(g."settings") = 'object'
  AND EXISTS (
    SELECT 1
    FROM jsonb_each(g."settings") AS entry
    WHERE entry.key = ANY (ARRAY[
        'autorole',
        'bulkrole',
        'voiceroles',
        'antinuke',
        'automod',
        'autorecovery',
        'backups',
        'betrayal',
        'join-gate',
        'panic',
        'verification',
        'reminders'
    ])
      AND jsonb_typeof(entry.value) = 'object'
      AND entry.value ? 'enabled'
);
