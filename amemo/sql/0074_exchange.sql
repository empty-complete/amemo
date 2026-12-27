-- Export and import of reference files (literature design, sections 8.1 and 8.2; plan parts lit-26 and lit-27).
-- Written whole now: a correction takes a number 0076-0079. Additive only: a base of 0.1.0a18 opens after it.
--
-- bib_export: a remembered export file. place: the file amemo writes, in the form of its host (places.form): the
-- folder the person chose and the name amemo gave. format: bibtex, ris or csl. selection: what goes in (refs, folder,
-- tag or every card) and whether paths go with it. written_hash: sha256 of what amemo wrote, line ends made \n: a
-- file whose hash differs was changed elsewhere and is never written over without «Заменить».
-- bib_import: one imported file, for the person's own memory of it (name, format, encoding, entries).
-- Both are tables of this computer only: they go to the backup with the base, never to an exchange or a cloud crystal.
CREATE TABLE bib_export (
    id            uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    place         text NOT NULL CHECK (place <> ''),
    host          text NOT NULL CHECK (host IN ('win', 'wsl', 'posix')),
    format        text NOT NULL CHECK (format IN ('bibtex', 'ris', 'csl')),
    selection     jsonb NOT NULL,
    written_hash  text,
    written_at    timestamptz,
    added_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bib_import (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    file_name  text NOT NULL,
    format     text NOT NULL CHECK (format IN ('bibtex', 'ris', 'csl')),
    encoding   text NOT NULL,
    entries    integer NOT NULL CHECK (entries >= 0),
    at         timestamptz NOT NULL DEFAULT now()
);
