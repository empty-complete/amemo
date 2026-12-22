-- Topics of a report's findings that the owner declined: they stay folded after a reload.
ALTER TABLE catalyst_report ADD COLUMN declined text[] NOT NULL DEFAULT '{}';
