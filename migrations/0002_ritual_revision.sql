-- Cloud async repository optimistic concurrency fence.
-- Apply after 0001; never run the legacy synchronous store against this cloud DB.
ALTER TABLE ritual_runs ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
