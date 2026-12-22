-- The owner's one answer per job after the subscription stopped (no login, a limit, a time-out): continue on the
-- API key ('paid') or wait for the subscription ('wait'). amemo never moves a job to a paid key on its own.
ALTER TABLE catalyst_job ADD COLUMN switch text CHECK (switch IN ('paid', 'wait'));
