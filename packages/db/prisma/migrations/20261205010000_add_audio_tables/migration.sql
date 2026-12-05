-- CreateTable
CREATE TABLE IF NOT EXISTS "audio_configs" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "default_volume" INTEGER NOT NULL DEFAULT 100,
    "max_queue_length" INTEGER NOT NULL DEFAULT 250,
    "dj_role_id" TEXT,
    "auto_disconnect_delay_sec" INTEGER NOT NULL DEFAULT 60,
    "default_loop_mode" TEXT NOT NULL DEFAULT 'off',
    "autoplay" BOOLEAN NOT NULL DEFAULT false,
    "active_filter" TEXT NOT NULL DEFAULT 'none',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "audio_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "audio_saved_tracks" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "uri" TEXT NOT NULL,
    "artwork_url" TEXT,
    "saved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audio_saved_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "audio_history" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "uri" TEXT NOT NULL,
    "artwork_url" TEXT,
    "played_by" TEXT NOT NULL,
    "played_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audio_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "audio_configs_guild_id_key" ON "audio_configs"("guild_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "audio_saved_tracks_user_id_idx" ON "audio_saved_tracks"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "audio_saved_tracks_user_id_uri_key" ON "audio_saved_tracks"("user_id", "uri");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "audio_history_guild_id_played_at_idx" ON "audio_history"("guild_id", "played_at");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "audio_configs" ADD CONSTRAINT "audio_configs_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "guilds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "audio_history" ADD CONSTRAINT "audio_history_guild_id_fkey" FOREIGN KEY ("guild_id") REFERENCES "guilds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
