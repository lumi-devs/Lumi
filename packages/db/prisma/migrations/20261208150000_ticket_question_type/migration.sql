UPDATE "guilds"
SET "settings" = jsonb_set(
  "settings",
  '{tickets,questions}',
  (
    SELECT jsonb_agg(
      CASE WHEN question ? 'type' THEN question ELSE question || '{"type":"text"}'::jsonb END
      ORDER BY position
    )
    FROM jsonb_array_elements("settings" -> 'tickets' -> 'questions')
      WITH ORDINALITY AS entries(question, position)
  )
)
WHERE jsonb_typeof("settings" -> 'tickets' -> 'questions') = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("settings" -> 'tickets' -> 'questions') AS question
    WHERE NOT (question ? 'type')
  );
