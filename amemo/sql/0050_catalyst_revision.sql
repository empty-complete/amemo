-- Private reports outlive their dialogue threads. No FK from a manifest to mutable knowledge.
CREATE TABLE catalyst_report (
    id uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    owner text NOT NULL,
    job uuid UNIQUE REFERENCES catalyst_job,
    selection jsonb NOT NULL,
    scope_key text NOT NULL,
    epoch bigint NOT NULL,
    mode text NOT NULL CHECK (mode IN ('incremental','full')),
    language text NOT NULL,
    method text NOT NULL,
    baseline uuid REFERENCES catalyst_report ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    finished_at timestamptz,
    cursor_crystal uuid,
    cursor_atom uuid
);
CREATE INDEX catalyst_report_history ON catalyst_report(owner,scope_key,created_at DESC);
CREATE TABLE catalyst_snapshot_item (
    report uuid NOT NULL REFERENCES catalyst_report ON DELETE CASCADE,
    atom uuid NOT NULL, revision uuid NOT NULL, crystal uuid NOT NULL,
    schema_id text NOT NULL, generation bigint NOT NULL,
    input_hash text NOT NULL, topics text[] NOT NULL,
    metadata jsonb NOT NULL, fragments jsonb NOT NULL,
    PRIMARY KEY (report,atom)
);
CREATE INDEX catalyst_snapshot_page ON catalyst_snapshot_item(report,crystal,atom);
CREATE TABLE catalyst_revision_topic (
    report uuid NOT NULL, topic text NOT NULL, crystal uuid NOT NULL, atom uuid NOT NULL,
    PRIMARY KEY (report,topic,crystal,atom),
    FOREIGN KEY(report,atom) REFERENCES catalyst_snapshot_item(report,atom) ON DELETE CASCADE
);
CREATE TABLE catalyst_report_dependency (
    report uuid NOT NULL,
    unit uuid NOT NULL,
    input_id uuid NOT NULL,
    version text NOT NULL,
    PRIMARY KEY(report,unit,input_id),
    FOREIGN KEY(report,unit) REFERENCES catalyst_snapshot_item(report,atom) ON DELETE CASCADE
);
CREATE INDEX catalyst_report_reverse ON catalyst_report_dependency(report,input_id,unit);
CREATE TABLE catalyst_revision_unit (
    report uuid NOT NULL, atom uuid NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('reviewed','reused','skipped','uncertain')),
    reason text, checks text[] NOT NULL,
    PRIMARY KEY(report,atom),
    FOREIGN KEY(report,atom) REFERENCES catalyst_snapshot_item(report,atom) ON DELETE CASCADE
);
CREATE TABLE catalyst_finding (
    report uuid NOT NULL, unit uuid NOT NULL, topic text NOT NULL, body jsonb NOT NULL,
    PRIMARY KEY(report,unit,topic),
    FOREIGN KEY(report,unit) REFERENCES catalyst_revision_unit(report,atom) ON DELETE CASCADE
);

CREATE INDEX catalyst_revision_model_read ON catalyst_step(job,split_part(step,'/',1))
    WHERE dispatched AND response IS NOT NULL;
