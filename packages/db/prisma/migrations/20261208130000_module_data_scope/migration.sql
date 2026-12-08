DELETE FROM "module_data" WHERE "guild_id" = 'global';

CREATE TYPE "module_data_scope" AS ENUM ('guild', 'user', 'global');

ALTER TABLE "module_data" ADD COLUMN "scope" "module_data_scope";

UPDATE "module_data" SET "scope" = 'guild';

ALTER TABLE "module_data" ALTER COLUMN "scope" SET NOT NULL;

ALTER TABLE "module_data" ALTER COLUMN "guild_id" DROP NOT NULL;

DROP INDEX "module_data_guild_id_module_name_target_id_key_key";

ALTER TABLE "module_data" ADD CONSTRAINT "module_data_scope_guild_id_check" CHECK (
    ("scope" = 'guild' AND "guild_id" IS NOT NULL) OR
    ("scope" <> 'guild' AND "guild_id" IS NULL)
);

CREATE UNIQUE INDEX "module_data_guild_scope_key" ON "module_data"("guild_id", "module_name", "target_id", "key") WHERE "guild_id" IS NOT NULL;

CREATE UNIQUE INDEX "module_data_global_scope_key" ON "module_data"("module_name", "target_id", "key") WHERE "guild_id" IS NULL;
