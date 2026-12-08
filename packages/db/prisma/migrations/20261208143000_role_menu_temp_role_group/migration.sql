-- Reaction menus removed
DELETE FROM "role_menu_messages" WHERE "style" = 'reactions';

-- Temp role rows record their group and option
ALTER TABLE "role_menu_temp_roles" ADD COLUMN "group_id" TEXT;
ALTER TABLE "role_menu_temp_roles" ADD COLUMN "option_id" TEXT;

UPDATE "role_menu_temp_roles" AS t
SET "group_id" = matched."group_id",
    "option_id" = matched."option_id"
FROM (
    SELECT DISTINCT ON (t2."id")
        t2."id" AS temp_id,
        o."group_id" AS "group_id",
        o."id" AS "option_id"
    FROM "role_menu_temp_roles" AS t2
    INNER JOIN "role_menu_groups" AS g ON g."guild_id" = t2."guild_id"
    INNER JOIN "role_menu_options" AS o ON o."group_id" = g."id" AND o."role_id" = t2."role_id"
    ORDER BY t2."id", o."position", o."id"
) AS matched
WHERE t."id" = matched."temp_id";

DELETE FROM "role_menu_temp_roles" WHERE "group_id" IS NULL;

ALTER TABLE "role_menu_temp_roles" ALTER COLUMN "group_id" SET NOT NULL;
