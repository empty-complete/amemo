-- Local personal destinations and revocable memory. The universal atom default stays unchanged.
CREATE TABLE catalyst_destination (
    owner text NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('inbox','agent_inbox','catalyst')),
    crystal uuid NOT NULL UNIQUE REFERENCES crystal(id),
    PRIMARY KEY (owner, purpose)
);
CREATE TABLE catalyst_consent (
    owner text PRIMARY KEY,
    profile boolean NOT NULL DEFAULT false,
    epoch bigint NOT NULL DEFAULT 0
);
CREATE TABLE catalyst_memory_item (
    atom uuid PRIMARY KEY REFERENCES atom(id),
    owner text NOT NULL,
    partition text NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('agreement','observation','profile')),
    known_basis boolean NOT NULL,
    forgotten boolean NOT NULL DEFAULT false
);
CREATE OR REPLACE VIEW catalyst_agent_excluded AS SELECT atom FROM catalyst_memory_item;
CREATE TABLE catalyst_dependency (
    result_id uuid NOT NULL REFERENCES catalyst_memory_item(atom),
    source_revision uuid NOT NULL REFERENCES atom_revision(id),
    PRIMARY KEY (result_id, source_revision)
);
CREATE INDEX catalyst_dependency_source ON catalyst_dependency(source_revision);
-- Source IDs alone survive a request to stop extraction.
CREATE TABLE catalyst_exclusion (
    owner text NOT NULL,
    source_atom uuid NOT NULL REFERENCES atom(id),
    PRIMARY KEY (owner, source_atom)
);
CREATE TABLE catalyst_suppressed (
    owner text NOT NULL,
    fingerprint text NOT NULL,
    PRIMARY KEY (owner, fingerprint)
);
ALTER TABLE agent_chat_turn ADD COLUMN memory_context uuid[];
