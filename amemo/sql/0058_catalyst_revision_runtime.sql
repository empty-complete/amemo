-- Topics of a report's findings that the owner declined: they stay folded after a reload.
ALTER TABLE catalyst_report ADD COLUMN declined text[] NOT NULL DEFAULT '{}';
-- How often a job planned again after its input changed (jobs.replan); past the limit it pauses.
ALTER TABLE catalyst_job ADD COLUMN replans integer NOT NULL DEFAULT 0 CHECK (replans >= 0);
-- «ask»: the job asked, was answered or lost a sign-in, so a paid turn needs a question that names its key first.
ALTER TABLE catalyst_job DROP CONSTRAINT catalyst_job_switch_check;
ALTER TABLE catalyst_job ADD CONSTRAINT catalyst_job_switch_check CHECK (switch IN ('paid', 'wait', 'ask'));
-- The keys (connection id and client) and the price the job's latest question named: «continue» covers only these.
ALTER TABLE catalyst_job ADD COLUMN consent jsonb;
-- Why the service, not the person, paused the job (its input or connections changed); it is tried again.
ALTER TABLE catalyst_job ADD COLUMN held text;
