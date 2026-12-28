-- «Прибирать записи» (a20, amemo/maintenance/tidy.py): Catalyst cuts a text that is one wall into parts, the words
-- stay. Off until the person turns it on.
ALTER TABLE maintenance_state ADD COLUMN tidies boolean NOT NULL DEFAULT false;

-- One try per text: what did not come out, what the person declined or took back is not tried again until the text
-- of the record changes. revision — the version he wrote himself; NULL — a proposal, or nothing came of it.
-- failed — the question got no answer: one more is asked in a week.
CREATE TABLE catalyst_tidy (
    atom_id   uuid PRIMARY KEY,
    text_hash text NOT NULL,
    revision  uuid,
    failed    boolean NOT NULL DEFAULT false,
    tried_at  timestamptz NOT NULL DEFAULT now()
);
