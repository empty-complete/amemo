-- Keep the outcome of the last attempt to register this vault's OS schedule.
ALTER TABLE maintenance_state ADD COLUMN schedule_error text;
