-- Local receipts for undo. A folder advances its integer cursor once per file.
CREATE TABLE doc_job_card (
    job_id     uuid NOT NULL REFERENCES doc_job (id) ON DELETE CASCADE,
    card       uuid NOT NULL,
    revision   uuid NOT NULL,
    PRIMARY KEY (job_id, card)
);
