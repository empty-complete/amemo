-- One keeper links and reviews (spec 2026-12-08-amemo-ux-overhaul-design, part 4; plan 2026-12-08-amemo-keeper-agents).
-- The review stays a separate run. A second model is the owner's option, off by default.
-- independent: did the two runs have two different observed exact models. NULL — applied before this migration,
-- when publication required exactly that, so NULL counts as independent. Old rows are not rewritten.
ALTER TABLE maintenance_state ADD COLUMN independent_review boolean NOT NULL DEFAULT false;
ALTER TABLE link_review ADD COLUMN independent boolean;
ALTER TABLE enrich_review ADD COLUMN independent boolean;
-- Model IDs now come from provider lists: OpenCode uses provider/model.
ALTER TABLE maintenance_state
    DROP CONSTRAINT maintenance_state_linker_check,
    DROP CONSTRAINT maintenance_state_reviewer_check,
    ADD CONSTRAINT maintenance_state_linker_check CHECK (linker ~ '^[a-z0-9-]+:[A-Za-z0-9][A-Za-z0-9._/:-]*$'),
    ADD CONSTRAINT maintenance_state_reviewer_check CHECK (reviewer ~ '^[a-z0-9-]+:[A-Za-z0-9][A-Za-z0-9._/:-]*$');
