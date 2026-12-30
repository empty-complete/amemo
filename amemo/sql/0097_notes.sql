-- Requests in notes (amemo/catalyst/requests.py): what Catalyst has read, the marks at a record and what the person
-- taught him about names. These tables never leave this computer. amemo_right comes with 0096.

-- A record without a row counts as read when its text is older than maintenance_state.requests_since: the update
-- writes no row and no old note is obeyed.
CREATE TABLE note_read (
    record     uuid PRIMARY KEY REFERENCES atom (id) ON DELETE CASCADE,
    n          integer NOT NULL CHECK (n >= 1),              -- the newest revision of the person that he has read
    at         timestamptz NOT NULL DEFAULT now(),
    changeset  uuid REFERENCES changeset (id),               -- his last package at this record
    undone     boolean NOT NULL DEFAULT false,               -- the person took that package back
    left_there jsonb NOT NULL DEFAULT '[]'                   -- [{say, why}]: requests that stay in the text
);
CREATE INDEX note_read_changeset ON note_read (changeset) WHERE changeset IS NOT NULL;

CREATE TABLE note_mark (
    id        uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    record    uuid NOT NULL REFERENCES atom (id) ON DELETE CASCADE,
    kind      text NOT NULL CHECK (kind IN ('who', 'which', 'link', 'again')),
    word      text NOT NULL DEFAULT '',                      -- as it stands in the text
    name      text NOT NULL DEFAULT '',                      -- as it is shown
    key       text NOT NULL DEFAULT '',                      -- who.key: one question for one name
    options   uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(options) <= 3),
    present   uuid REFERENCES atom (id) ON DELETE SET NULL,  -- what is bound now and is in doubt
    say       text NOT NULL DEFAULT '',                      -- the request that leaves the text with the answer
    changeset uuid REFERENCES changeset (id),                -- the package this doubt is about
    by        text NOT NULL CHECK (by IN ('person', 'catalyst')),
    looks     smallint NOT NULL DEFAULT 0 CHECK (looks BETWEEN 0 AND 2),
    made_at   timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz,
    answer    text CHECK (answer IN ('bound', 'new', 'not_person', 'nothing', 'same', 'changed', 'gone')),
    answered  uuid REFERENCES atom (id) ON DELETE SET NULL,
    answer_cs uuid REFERENCES changeset (id),                -- the package of the answer: taken back, it asks again
    CHECK ((closed_at IS NULL) = (answer IS NULL))
);
CREATE UNIQUE INDEX note_mark_open ON note_mark (record, kind, key) WHERE closed_at IS NULL;
CREATE INDEX note_mark_key ON note_mark (key) WHERE closed_at IS NULL;
CREATE INDEX note_mark_record ON note_mark (record, closed_at);
CREATE INDEX note_mark_answer ON note_mark (answer_cs) WHERE answer_cs IS NOT NULL;

CREATE TABLE name_word (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    crystal   uuid NOT NULL REFERENCES crystal (id),
    key       text NOT NULL CHECK (key <> ''),
    person    uuid REFERENCES atom (id) ON DELETE CASCADE,   -- NULL: this word is not a person
    record    uuid REFERENCES atom (id) ON DELETE CASCADE,   -- NULL: everywhere in the crystal
    yes       boolean NOT NULL,
    changeset uuid REFERENCES changeset (id),                -- the package it was said with
    at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX name_word_key ON name_word (crystal, key, id DESC);
CREATE INDEX name_word_changeset ON name_word (changeset) WHERE changeset IS NOT NULL;

-- the packages of requests are a few of all: what he did at one record is read from their reports
CREATE INDEX changeset_requests ON changeset (created_at) WHERE report_format = 'amem.requests/1';

ALTER TABLE written_here ADD COLUMN pasted jsonb;            -- [[from, to], …] in the text of this package
ALTER TABLE maintenance_state
    ADD COLUMN requests_since timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN reading_since  timestamptz;                   -- a turn over the notes is running since then

-- A move between two crystals where Catalyst has the same right proves nothing wrong: the epoch stays, so his pass
-- goes on and the earlier talk stays readable.
CREATE FUNCTION amemo_catalyst_atom_moved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE catalyst_policy_epoch e SET epoch = e.epoch + 1
        WHERE amemo_right(e.owner, 'catalyst', OLD.crystal) <> amemo_right(e.owner, 'catalyst', NEW.crystal);
    RETURN NULL;
END $$;
DROP TRIGGER catalyst_atom_moved ON atom;
CREATE TRIGGER catalyst_atom_moved AFTER UPDATE OF crystal ON atom FOR EACH ROW
    WHEN (OLD.crystal IS DISTINCT FROM NEW.crystal) EXECUTE FUNCTION amemo_catalyst_atom_moved();
