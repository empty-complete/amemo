-- Каталист разбирает очередь проверки (спецификация 2026-12-15-amemo-catalyst-review-design, план того же дня).
ALTER TABLE maintenance_run DROP CONSTRAINT maintenance_run_role_check;
ALTER TABLE maintenance_run ADD CONSTRAINT maintenance_run_role_check CHECK (role IN ('linker', 'reviewer', 'verifier'));
ALTER TABLE run_credential DROP CONSTRAINT run_credential_role_check;
ALTER TABLE run_credential ADD CONSTRAINT run_credential_role_check CHECK (role IN ('linker', 'reviewer', 'verifier'));
ALTER TABLE maintenance_state ADD COLUMN catalyst_verifies boolean NOT NULL DEFAULT false;   -- выключено: включает человек
ALTER TABLE maintenance_state ADD COLUMN verify_budget integer NOT NULL DEFAULT 100
    CHECK (verify_budget BETWEEN 1 AND 500);

-- кто проверял и по какому месту источника (модель — наблюдённая после конца запуска)
ALTER TABLE verification ADD COLUMN run_id uuid;
ALTER TABLE verification ADD COLUMN model text;
ALTER TABLE verification ADD COLUMN place jsonb CHECK (place IS NULL OR jsonb_typeof(place) = 'object');

-- Ссылки на пункты, вердикты и атомы — без внешних ключей: снятие командного кристалла (sync.purge) удаляет их
-- строки, а эти таблицы — служебные следы прохода, которые не должны держать запись якорем.
CREATE TABLE catalyst_verdict (
    id              uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    run_id          uuid NOT NULL REFERENCES maintenance_run (id),
    review_item_id  uuid NOT NULL,
    revision_id     uuid NOT NULL,
    kind            text NOT NULL CHECK (kind IN ('verdict', 'recommendation')),
    outcome         text CHECK (outcome IN ('confirmed', 'refuted', 'doubt', 'no_source')),
    confidence      double precision CHECK (confidence >= 0 AND confidence <= 1),
    recommend       text CHECK (recommend IN ('accept', 'reject')),
    sure            boolean,
    reason          text NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
    place           jsonb,
    state           text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged', 'applied', 'published', 'void')),
    verification_id uuid,
    created_at      timestamptz NOT NULL DEFAULT now(),
    decided_at      timestamptz,
    CHECK ((kind = 'verdict') = (outcome IS NOT NULL)),
    CHECK ((kind = 'recommendation') = (recommend IS NOT NULL AND sure IS NOT NULL))
);
CREATE UNIQUE INDEX catalyst_verdict_once ON catalyst_verdict (run_id, review_item_id);
CREATE INDEX catalyst_verdict_item ON catalyst_verdict (review_item_id, created_at DESC) WHERE state = 'published';

CREATE TABLE review_batch (
    id         uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    agent      text NOT NULL REFERENCES agent (id),
    reason     text,
    created_at timestamptz NOT NULL DEFAULT now(),
    undone_at  timestamptz
);
CREATE TABLE review_batch_item (
    batch_id        uuid NOT NULL REFERENCES review_batch (id),
    review_item_id  uuid NOT NULL,
    verification_id uuid NOT NULL,
    record_id       uuid NOT NULL,
    status_before   text NOT NULL,
    status_after    text NOT NULL,
    closed_items    uuid[] NOT NULL DEFAULT '{}',
    reopened_item   uuid,
    PRIMARY KEY (batch_id, review_item_id)
);

CREATE TABLE catalyst_memory (
    id          uuid PRIMARY KEY CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]'),
    text        text NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
    origin      text NOT NULL CHECK (origin IN ('pass', 'moved')),
    moved_from  uuid,
    run_id      uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CHECK (origin = 'moved' OR length(text) <= 300)
);
CREATE TABLE catalyst_note_flag (
    atom_id     uuid PRIMARY KEY,
    problems    text[] NOT NULL,
    found_at    timestamptz NOT NULL DEFAULT now(),
    decision    text CHECK (decision IN ('moved', 'kept')),
    decided_at  timestamptz,
    decided_by  text REFERENCES agent (id)
);
