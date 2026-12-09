-- Drop the unused per-guild audio configuration table. Audio settings live in
-- module_config (`moduleConfig`), so this table and its Guild relation are dead.
DROP TABLE "audio_configs";
