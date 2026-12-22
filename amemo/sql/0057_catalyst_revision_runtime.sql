-- Topics of a report's findings that the owner declined: they stay folded after a reload.
ALTER TABLE catalyst_report ADD COLUMN declined text[] NOT NULL DEFAULT '{}';
-- How often a job planned again after its input changed (jobs.replan); past the limit it pauses.
ALTER TABLE catalyst_job ADD COLUMN replans integer NOT NULL DEFAULT 0 CHECK (replans >= 0);
