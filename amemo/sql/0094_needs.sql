-- «Новое»: what waits for the answer of the person. The questions themselves are never stored: amemo/needs.py reads
-- them from the tables they live in. Here are only the marks of the person and what «Вернуть» needs.

-- «Позже» and «opened», instead of the keys each browser kept for itself. key names one question (needs.py).
CREATE TABLE need_mark (
    person      uuid NOT NULL,
    key         text NOT NULL CHECK (length(key) BETWEEN 3 AND 200),
    seen_at     timestamptz,
    later_until timestamptz,
    times       smallint NOT NULL DEFAULT 0 CHECK (times >= 0),
    PRIMARY KEY (person, key)
);

-- One answer and how to take it back: ids, statuses and times, never a text of a record and never a path.
CREATE TABLE need_answer (
    id        uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    person    uuid NOT NULL,
    key       text NOT NULL CHECK (length(key) BETWEEN 3 AND 200),
    kind      text NOT NULL,
    answer    text NOT NULL,
    undo      jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(undo) = 'object'),
    at        timestamptz NOT NULL DEFAULT now(),
    undone_at timestamptz
);
CREATE INDEX need_answer_at ON need_answer (at);

-- The questions a server keeps for this person, as the last exchange brought them.
ALTER TABLE remote ADD COLUMN needs jsonb;

-- News: a first mark for everybody who has none, so old records are not news. The mark of an own amemo is a time, the
-- one of a server a number of its exchange log; who joins later gets it at joining (team._join_new, news.first_mark).
INSERT INTO read_mark (crystal, person, at)
SELECT c.id, p.uid, now() FROM crystal c CROSS JOIN person p
WHERE p.agent LIKE 'person:%' AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'team')
ON CONFLICT (crystal, person) DO NOTHING;

INSERT INTO read_mark (crystal, person, seq)
SELECT c.id, m.person, (SELECT coalesce(max(seq), 0) FROM sync_log) FROM crystal c CROSS JOIN member m
WHERE EXISTS (SELECT 1 FROM meta WHERE key = 'team')
ON CONFLICT (crystal, person) DO NOTHING;
