ALTER TABLE "autorole_pending" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "autorole_pending" ADD COLUMN "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "autorole_pending" SET "next_attempt_at" = "assign_at";

DROP INDEX "autorole_pending_assign_at_idx";

CREATE INDEX "autorole_pending_next_attempt_at_idx" ON "autorole_pending"("next_attempt_at");
