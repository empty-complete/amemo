-- Local receipts for undo. A folder advances its integer cursor once per file.
CREATE TABLE doc_job_card (
    job_id     uuid NOT NULL REFERENCES doc_job (id) ON DELETE CASCADE,
    card       uuid NOT NULL,
    revision   uuid NOT NULL,
    PRIMARY KEY (job_id, card)
);

-- A list check may retract its own mark only while that exact revision stands.
CREATE TABLE doc_list_retraction (
    card       uuid PRIMARY KEY,
    revision   uuid NOT NULL
);

-- A local reading of the current file, separate from the immutable citation in the record.
CREATE TABLE doc_quote_location (
    source_id  uuid PRIMARY KEY REFERENCES source (id) ON DELETE CASCADE,
    version    integer NOT NULL,
    page       integer NOT NULL CHECK (page > 0)
);
