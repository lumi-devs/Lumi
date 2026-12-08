ALTER TABLE "bulk_role_jobs" ADD COLUMN "targets" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "bulk_role_jobs" ADD COLUMN "target_cursor" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "bulk_role_jobs" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
