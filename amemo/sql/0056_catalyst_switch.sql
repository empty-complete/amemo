-- The owner's one answer per job after the connections without payment per use stopped (no login, a limit, a
-- failure, amemo's own runs): continue on the API key ('paid') or wait for the subscription ('wait'). amemo never
-- moves a job to a paid key on its own.
ALTER TABLE catalyst_job ADD COLUMN switch text CHECK (switch IN ('paid', 'wait'));
-- Refusals of a client before this moment are forgotten: the wait elapsed or the owner resumed the job.
ALTER TABLE catalyst_job ADD COLUMN free_after timestamptz;
-- How often the job has waited for the subscription: the next try comes after 15, 30, then every 60 minutes.
ALTER TABLE catalyst_job ADD COLUMN waits integer NOT NULL DEFAULT 0 CHECK (waits >= 0);
-- The earliest moment a refused client said its limit resets, when one said it.
ALTER TABLE catalyst_job ADD COLUMN reset_at timestamptz;
-- A paid key was offered in this job (the question or a wait with «continue on the key»): its refusal lines need no
-- advice to connect a key.
ALTER TABLE catalyst_job ADD COLUMN offered boolean NOT NULL DEFAULT false;
-- Why the job was closed without finishing, when it was not one of its steps (job_deadline: a day passed).
ALTER TABLE catalyst_job ADD COLUMN ended text CHECK (ended IN ('job_deadline'));
-- A refused turn that cost nothing is not one of a step's three attempts, so the numbering goes on past 3.
ALTER TABLE catalyst_step DROP CONSTRAINT catalyst_step_attempt_check;
ALTER TABLE catalyst_step ADD CONSTRAINT catalyst_step_attempt_check CHECK (attempt BETWEEN 1 AND 1000);
-- A revision that reused pages reviewed on the same model keeps that note, even when the earlier report is deleted.
ALTER TABLE catalyst_report ADD COLUMN reused_same_model boolean NOT NULL DEFAULT false;
