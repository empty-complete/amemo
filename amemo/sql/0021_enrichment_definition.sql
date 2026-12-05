-- A reviewed definition follows the same proposal and verdict lifecycle as other enrichment operations.
ALTER TABLE enrich_proposal DROP CONSTRAINT enrich_proposal_op_check;
ALTER TABLE enrich_proposal ADD CONSTRAINT enrich_proposal_op_check
    CHECK (op IN ('classify', 'split', 'group', 'define'));
