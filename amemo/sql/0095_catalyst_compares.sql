-- Catalyst compares the records of programs with their documents by himself (a20, design-news 4 and 7.3).

-- A portion of his pass is a group decision of its own: with it «Вернуть» knows the statuses before and after.
ALTER TABLE review_batch ADD COLUMN run_id uuid;
CREATE INDEX review_batch_run ON review_batch (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX review_batch_item_verification ON review_batch_item (verification_id);
