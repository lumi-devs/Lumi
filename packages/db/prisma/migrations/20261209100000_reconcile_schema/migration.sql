ALTER TABLE "custom_command_schedules" DROP CONSTRAINT "custom_command_schedules_command_id_fkey";

ALTER TABLE "custom_commands" DROP CONSTRAINT "custom_commands_group_id_fkey";

ALTER TABLE "tempvc_channels" ALTER COLUMN "panel_message_id" SET DATA TYPE TEXT;

ALTER TABLE "ticket_tags" ALTER COLUMN "updated_at" DROP DEFAULT;

DROP TABLE "custom_command_groups";

DROP TABLE "custom_command_kv";

DROP TABLE "custom_command_schedules";

DROP TABLE "custom_commands";

ALTER INDEX "stats_message_buckets_guild_id_channel_id_user_id_bucket_start_" RENAME TO "stats_message_buckets_guild_id_channel_id_user_id_bucket_st_key";

ALTER INDEX "stats_voice_buckets_guild_id_channel_id_user_id_bucket_start_ke" RENAME TO "stats_voice_buckets_guild_id_channel_id_user_id_bucket_star_key";
