CREATE TABLE "scheduled_jobs" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(128) NOT NULL,
    "guild_id" TEXT,
    "run_at" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "locked_by" TEXT,
    "locked_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "scheduled_jobs_status_run_at_idx" ON "scheduled_jobs"("status", "run_at");

CREATE INDEX "scheduled_jobs_guild_id_idx" ON "scheduled_jobs"("guild_id");

CREATE INDEX "moderation_cases_guild_id_target_id_type_active_idx" ON "moderation_cases"("guild_id", "target_id", "type", "active");
