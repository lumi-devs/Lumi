ALTER TABLE "reminders" ADD COLUMN "claimed_at" TIMESTAMP(3);

CREATE INDEX "reminders_status_claimed_at_idx" ON "reminders"("status", "claimed_at");
