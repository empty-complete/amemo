-- Catalyst gives no advice any more, so there is nothing to pause: nothing read this column of 0092.
ALTER TABLE maintenance_state DROP COLUMN advice_paused;

-- An import from before the mark amem.import/1 is known by the questions it left, too (authorship._legacy_import): the
-- pair of atom_revision_old_import (0082). Without it who wrote a text is asked of the questions of the whole base.
CREATE INDEX review_item_old_import ON review_item (changeset_id)
    WHERE reason = 'imported' AND changeset_id IS NOT NULL AND details ? 'origin_base';
