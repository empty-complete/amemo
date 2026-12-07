-- The vault owner may opt in to small, independently reviewed edits of a thought.
ALTER TABLE maintenance_state ADD COLUMN allow_clarity boolean NOT NULL DEFAULT false;
ALTER TABLE enrich_proposal DROP CONSTRAINT enrich_proposal_op_check;
ALTER TABLE enrich_proposal ADD CONSTRAINT enrich_proposal_op_check
    CHECK (op IN ('classify', 'split', 'group', 'define', 'clarify'));
