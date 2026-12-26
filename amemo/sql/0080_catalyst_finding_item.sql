-- The checks without a model run first (plan 04 T2, finding 04-structural-first): a deep revision stores their
-- findings for every page at its start, before the first model call, so a revision stopped early still names the
-- duplicates and broken links of the pages no model reached. Such a page has no catalyst_revision_unit row yet, so a
-- finding now refers to the page of the snapshot instead. Every existing row fits: a unit row itself refers to its
-- snapshot item. Deleting a report still deletes its findings (through the snapshot item).
ALTER TABLE catalyst_finding DROP CONSTRAINT catalyst_finding_report_unit_fkey;
ALTER TABLE catalyst_finding ADD CONSTRAINT catalyst_finding_report_unit_fkey
    FOREIGN KEY (report, unit) REFERENCES catalyst_snapshot_item(report, atom) ON DELETE CASCADE;
