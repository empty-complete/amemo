-- Styles of reference lists (literature design, sections 4.5 and 8.7; plan part lit-23a). Written whole now: a
-- correction takes a number 0076-0079. Additive only: a base of 0.1.0a18 opens after it.
--
-- id: the name of a style, the last part of the address in <id> of a CSL file (elsevier-with-titles) or an own name
-- of the GOST formatter (gost-2018). A shipped style lies as a file in the package of amemo, not here: its row
-- appears when it is removed or first used. added: a style a person added, its file in body byte for byte; with the
-- same id it covers the shipped one. used_at: the last list made with it (the latest one is the last choice).
-- removed_at: the style is removed; the row and the file stay, to come back and to carry dependent styles.
-- A table of this computer only: it goes to the backup with the base, never to an exchange or a cloud crystal.
CREATE TABLE bib_style (
    id          text NOT NULL CHECK (id <> ''),
    origin      text NOT NULL CHECK (origin IN ('shipped', 'added')),
    name        text,
    updated     date,
    body        text CHECK (octet_length(body) <= 1048576),
    file_hash   text,
    parent      text,
    locale      text,
    added_at    timestamptz NOT NULL DEFAULT now(),
    used_at     timestamptz,
    removed_at  timestamptz,
    PRIMARY KEY (id, origin),
    CHECK (origin = 'shipped' OR (body IS NOT NULL AND body <> ''))
);
