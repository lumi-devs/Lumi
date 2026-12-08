-- Store the persistent control-panel message per temporary channel so
-- owner/member changes edit the existing panel instead of posting another one.
ALTER TABLE "tempvc_channels" ADD COLUMN "panel_message_id" VARCHAR(32);

-- The expiry sweep pages by `expires_at`; without this index every tick was a
-- full table scan on every replica.
CREATE INDEX "tempvc_channels_expires_at_idx" ON "tempvc_channels"("expires_at");
